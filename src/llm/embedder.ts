// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Semantic embedding entry point.
 *
 * The implementation has been split into:
 * - `./embedders/types`  — `EmbeddingVector`, `Embedder`, `EmbeddingCheckResult`
 * - `./embedders/local`  — `LocalEmbedder`, `DEFAULT_LOCAL_MODEL`
 * - `./embedders/remote` — `RemoteEmbedder`, `hasRemoteEndpoint`
 * - `./embedders/cache`  — LRU `embedCache`, `clearEmbeddingCache`,
 *                          `embedCacheKey`
 *
 * This module picks the configured implementation and owns the shared cache
 * and local model lifetime.
 *
 * Tests can construct fresh `LocalEmbedder` / `RemoteEmbedder` instances
 * directly from their submodules to avoid module-level state pollution.
 */

import type { EmbeddingConnectionConfig } from "../core/config/config";
import { embedCacheKey, getCachedEmbedding, setCachedEmbedding } from "./embedders/cache";
import {
  DETERMINISTIC_EMBED_MODEL_ID,
  deterministicEmbed,
  isDeterministicEmbedEnabled,
} from "./embedders/deterministic";
import { DEFAULT_LOCAL_MODEL, LocalEmbedder, LocalRuntimeUnavailableError } from "./embedders/local";
import type { EmbeddingBatchCommit, EmbeddingSkipHandler } from "./embedders/remote";
import { hasRemoteEndpoint, RemoteEmbedder } from "./embedders/remote";
import type { EmbeddingCheckResult, EmbeddingVector } from "./embedders/types";

// ── Shared exports ──────────────────────────────────────────────────────────

export { clearEmbeddingCache } from "./embedders/cache";
export { _setLocalPipelineLoaderForTests, DEFAULT_LOCAL_MODEL } from "./embedders/local";
export type { EmbeddingBatchCommit, EmbeddingBatchSkip, EmbeddingSkipHandler } from "./embedders/remote";
export type { EmbeddingCheckResult, EmbeddingVector } from "./embedders/types";

// ── Test seam ────────────────────────────────────────────────────────────────
// Swap-and-restore overrides. Inert in production; only tests install fakes,
// via tests/_helpers/seams.ts (which restores them automatically after each
// test). See docs/architecture/specs/di-seams-plan.md.

interface EmbedderOverridesForTests {
  embed?: typeof embed;
  embedBatch?: typeof embedBatch;
  resolveEmbeddingModelId?: typeof resolveEmbeddingModelId;
  checkEmbeddingAvailability?: typeof checkEmbeddingAvailability;
}

let embedderOverrides: EmbedderOverridesForTests | undefined;

/** TEST-ONLY. Swap embedder implementations; pass undefined to restore. */
export function _setEmbedderForTests(fakes?: EmbedderOverridesForTests): void {
  embedderOverrides = fakes;
}

// ── Singleton local embedder ────────────────────────────────────────────────
// `_localEmbedder` is an intentional module-level singleton but constructed
// lazily on first use. The loaded model is expensive to initialise (model
// download, runtime and session load) and is safe to share across calls
// because it is stateless once created. Deferring
// construction to first call keeps the module side-effect-free at import time,
// which matters for the test suite (single Bun process, ~120 test files).

let _localEmbedder: LocalEmbedder | undefined;

function getLocalEmbedder(): LocalEmbedder {
  if (!_localEmbedder) {
    _localEmbedder = new LocalEmbedder();
  }
  return _localEmbedder;
}

/**
 * Reset the cached local embedder pipeline. Used by tests that want a fresh
 * pipeline construction (e.g. to assert the dtype-fallback retry logic).
 */
export function resetLocalEmbedder(): void {
  getLocalEmbedder().reset();
}

/**
 * The runtime the local embedder has embedded with in this process, or
 * `undefined` when it has not loaded a model (nothing was embedded locally).
 */
export function localEmbeddingRuntime(): LocalEmbedder["runtime"] {
  return _localEmbedder?.runtime;
}

// ── Resolver ────────────────────────────────────────────────────────────────

/** One embedding provider, chosen once by {@link resolveEmbedder}. */
export interface ResolvedEmbedder {
  /** The `model_id` stored with vectors (and compared on mismatch to purge them). */
  readonly modelId: string;
  embed(text: string, signal?: AbortSignal): Promise<EmbeddingVector>;
  embedBatch(
    texts: string[],
    signal?: AbortSignal,
    onSkip?: EmbeddingSkipHandler,
    onBatch?: EmbeddingBatchCommit,
  ): Promise<(EmbeddingVector | undefined)[]>;
  checkAvailability(): Promise<EmbeddingCheckResult>;
}

/** A query embedding through the LRU cache, keyed by text and embedding config. */
function cachedEmbed(
  config: EmbeddingConnectionConfig | undefined,
  embedOnce: (text: string, signal?: AbortSignal) => Promise<EmbeddingVector>,
): ResolvedEmbedder["embed"] {
  return async (text, signal) => {
    const key = embedCacheKey(text, config);
    const cached = getCachedEmbedding(key);
    if (cached) return cached;
    const result = await embedOnce(text, signal);
    setCachedEmbedding(key, result);
    return result;
  };
}

const deterministicEmbedder: ResolvedEmbedder = {
  modelId: DETERMINISTIC_EMBED_MODEL_ID,
  embed: async (text) => deterministicEmbed(text),
  embedBatch: async (texts, _signal, _onSkip, onBatch) => {
    if (texts.length === 0) return [];
    const embeddings = texts.map((t) => deterministicEmbed(t));
    // One onBatch commit for the whole call, like the local/remote batched
    // paths: one per text opened one materializer transaction per entry.
    onBatch?.(
      embeddings.map((_embedding, i) => i),
      embeddings,
    );
    return embeddings;
  },
  checkAvailability: async () => ({ available: true }),
};

// The client is built per call: its constructor throws on an incomplete config,
// which only a real request should surface.
function remoteEmbedder(config: EmbeddingConnectionConfig): ResolvedEmbedder {
  return {
    modelId: config.model ?? "remote",
    embed: cachedEmbed(config, (text, signal) => new RemoteEmbedder(config).embed(text, signal)),
    embedBatch: async (texts, signal, onSkip, onBatch) =>
      texts.length === 0 ? [] : new RemoteEmbedder(config).embedBatch(texts, signal, onSkip, onBatch),
    checkAvailability: async () => {
      try {
        await new RemoteEmbedder(config).embed("test");
        return { available: true };
      } catch (err) {
        return {
          available: false,
          reason: "remote-unreachable",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

/**
 * `localModel` is honoured exactly: the singleton has no default model, so its
 * `embed()` would query with DEFAULT_LOCAL_MODEL while the index was built with
 * another, and nothing would detect it. With a `localModel` texts embed one at a time.
 */
function localEmbedder(config?: EmbeddingConnectionConfig): ResolvedEmbedder {
  const localModel = config?.localModel;
  return {
    modelId: localModel ?? DEFAULT_LOCAL_MODEL,
    embed: cachedEmbed(config, (text, signal) =>
      localModel ? getLocalEmbedder().embedWithModel(text, localModel) : getLocalEmbedder().embed(text, signal),
    ),
    embedBatch: async (texts, signal, _onSkip, onBatch) => {
      if (!localModel) return getLocalEmbedder().embedBatch(texts, signal, onBatch);
      const results: EmbeddingVector[] = [];
      for (const [i, text] of texts.entries()) {
        if (signal?.aborted) {
          throw signal.reason instanceof Error ? signal.reason : new Error("embedding interrupted");
        }
        const embedding = await getLocalEmbedder().embedWithModel(text, localModel);
        results.push(embedding);
        onBatch?.([i], [embedding]);
      }
      return results;
    },
    checkAvailability: async () => {
      try {
        await getLocalEmbedder().getPipeline(localModel);
        return { available: true };
      } catch (err) {
        return {
          available: false,
          reason: err instanceof LocalRuntimeUnavailableError ? "runtime-unavailable" : "model-download-failed",
          message: err instanceof Error ? err.message : String(err),
        };
      }
    },
  };
}

/**
 * The one place the embedding provider is chosen: deterministic mode
 * (env-gated, test/bench only), else the config's remote endpoint, else the
 * local model. Resolving loads nothing; a model loads on first use.
 */
export function resolveEmbedder(config?: EmbeddingConnectionConfig): ResolvedEmbedder {
  const chosen = isDeterministicEmbedEnabled()
    ? deterministicEmbedder
    : config && hasRemoteEndpoint(config)
      ? remoteEmbedder(config)
      : localEmbedder(config);
  const fakes = embedderOverrides;
  if (!fakes) return chosen;
  // A faked method replaces the whole call, cache and empty-input shortcut included.
  return {
    get modelId() {
      return fakes.resolveEmbeddingModelId ? fakes.resolveEmbeddingModelId(config) : chosen.modelId;
    },
    embed: (text, signal) => (fakes.embed ? fakes.embed(text, config, signal) : chosen.embed(text, signal)),
    embedBatch: (texts, signal, onSkip, onBatch) =>
      fakes.embedBatch
        ? fakes.embedBatch(texts, config, signal, onSkip, onBatch)
        : chosen.embedBatch(texts, signal, onSkip, onBatch),
    checkAvailability: () =>
      fakes.checkEmbeddingAvailability ? fakes.checkEmbeddingAvailability(config) : chosen.checkAvailability(),
  };
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Generate an embedding for the given text through the configured provider.
 * Remote and local results are cached in an LRU cache (max ~100 entries) keyed
 * by query text and embedding config.
 */
export async function embed(
  text: string,
  embeddingConfig?: EmbeddingConnectionConfig,
  signal?: AbortSignal,
): Promise<EmbeddingVector> {
  return resolveEmbedder(embeddingConfig).embed(text, signal);
}

/**
 * Generate embeddings for multiple texts in batch.
 * Remote endpoints use the OpenAI-compatible batch API, batched by an
 * estimated token budget (not a fixed document count, #874). A remote
 * sub-batch or oversized document that fails is skipped rather than
 * aborting the whole call: pass `onSkip` to learn which indices were
 * skipped and why; the result array holds `undefined` at those indices.
 * `onBatch`, when given, fires once per provider/local batch as it completes
 * (#954) so a caller can commit each batch's rows durably as they land
 * rather than buffering the whole call; see `EmbeddingBatchCommit`.
 */
export function embedBatch(
  texts: string[],
  embeddingConfig?: EmbeddingConnectionConfig,
  signal?: AbortSignal,
  onSkip?: EmbeddingSkipHandler,
  onBatch?: EmbeddingBatchCommit,
): Promise<(EmbeddingVector | undefined)[]> {
  return resolveEmbedder(embeddingConfig).embedBatch(texts, signal, onSkip, onBatch);
}

// ── Similarity ──────────────────────────────────────────────────────────────

// `cosineSimilarity` lives in `./embedders/types.ts` so importers
// (notably `db.ts`) can pull the math function without dragging in this
// module and the local embedder's import chain.
export { cosineSimilarity } from "./embedders/types";

// ── Model ID resolution ─────────────────────────────────────────────────────

/**
 * The stable `model_id` stored in `body_embeddings` (and used for the
 * drop-all-on-mismatch purge when the model changes): the remote model name,
 * else `localModel`, else `DEFAULT_LOCAL_MODEL`.
 */
export function resolveEmbeddingModelId(embeddingConfig?: EmbeddingConnectionConfig): string {
  return resolveEmbedder(embeddingConfig).modelId;
}

// ── Availability check ──────────────────────────────────────────────────────

/** Check whether embedding is available, with a detailed reason on failure. */
export function checkEmbeddingAvailability(embeddingConfig?: EmbeddingConnectionConfig): Promise<EmbeddingCheckResult> {
  return resolveEmbedder(embeddingConfig).checkAvailability();
}
