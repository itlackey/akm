// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Embedding connection config (`embedding`). Extracted verbatim from the former
 * `config-schema.ts` monolith — no behavior change.
 */
import { z } from "zod";
import { envReferenceApiKey, positiveInt, textTemplate } from "./primitives";

const EmbeddingOllamaOptionsSchema = z
  .object({
    num_ctx: positiveInt.optional().describe("Ollama's context window for embedding requests, in tokens."),
  })
  .passthrough();

/**
 * Embedding connection config. Both `endpoint` and `model` are optional:
 *   - Remote: provide `endpoint` (http/https URL) + `model`.
 *   - Local-only: omit `endpoint`/`model`; set `localModel` (or fall back to
 *     {@link DEFAULT_LOCAL_MODEL}).
 *
 * Consumers route via `hasRemoteEndpoint()` which checks for an http(s)
 * endpoint — absent fields take the local path naturally, no sentinels needed.
 */
export const EmbeddingConnectionConfigSchema = z
  .object({
    provider: z.string().optional().describe("The kind of embedding endpoint, such as ollama."),
    endpoint: z
      .string()
      .optional()
      .describe(
        "The address of the embedding endpoint. Without one, the default connection serves embedding.model, or a model runs on this computer.",
      ),
    model: z
      .string()
      .optional()
      .describe("The model that embedding.endpoint serves, or without one the default connection."),
    apiKey: envReferenceApiKey.optional().describe("The environment variable that holds the endpoint's key, as $NAME."),
    dimension: positiveInt.optional().describe("The length of the model's vectors."),
    localModel: z
      .string()
      .min(1)
      .optional()
      .describe("The embedding model to run on this computer. Default: Xenova/bge-small-en-v1.5."),
    /**
     * Per-document token cap applied BEFORE batching (default 512,
     * `DEFAULT_MAX_INPUT_TOKENS` in `src/llm/embedders/remote.ts`).
     * The materializer truncates a document's embedded text to
     * this cap (head only, unicode-safe) instead of skipping it outright, so
     * one oversized entry cannot fail a whole batch. Distinct from
     * `maxTokens` below, which bounds a whole HTTP REQUEST (many documents);
     * this bounds one DOCUMENT.
     */
    maxInputTokens: positiveInt.optional().describe("The most tokens of one document that are embedded. Default: 512."),
    /**
     * Client-side per-request token budget — how many documents' estimated
     * tokens fit in one HTTP request (default `DEFAULT_TOKEN_BUDGET` = 6000
     * in `src/llm/embedders/remote.ts`). With the 512-token `maxInputTokens`
     * cap above, a request carries about 11 documents by default.
     */
    maxTokens: positiveInt.optional().describe("The most tokens in one embedding request. Default: 6000."),
    batchSize: positiveInt.optional().describe("The most documents in one embedding request. Default: 100."),
    /**
     * Ollama's `num_ctx` ONLY — sent verbatim as
     * `options.num_ctx` on the native `/api/embed` request. It does not feed
     * the client-side request token budget (`maxTokens` above), so setting it
     * for the server's context window does not change request batching.
     */
    contextLength: positiveInt.optional().describe("Ollama's context window for embedding requests, in tokens."),
    ollamaOptions: EmbeddingOllamaOptionsSchema.optional(),
    /**
     * Per-request timeout in milliseconds for a remote embedding request
     * (default 120_000, `DEFAULT_EMBEDDING_TIMEOUT_MS` in
     * `src/llm/embedders/remote.ts`). The prior fixed 30s cut off a slow
     * local model server on a large token-bounded batch mid-response, with
     * no retry — every batch that hit it was silently dropped (#954).
     */
    timeoutMs: positiveInt
      .optional()
      .describe("How long an embedding request may take, in milliseconds. Default: 120000."),
    /**
     * How long search waits for the query embedding (default 3000,
     * `DEFAULT_QUERY_EMBED_TIMEOUT_MS` in `src/indexer/search/db-search.ts`).
     * On expiry the search is served by keyword ranking alone, with a warning.
     */
    queryTimeoutMs: positiveInt
      .optional()
      .describe(
        "How long a search waits for semantic results before it uses words alone, in milliseconds. Default: 3000.",
      ),
    /**
     * Text sent to the model around a search query, `{text}` marking the
     * query (a template without it is a prefix). Overrides the preset matched
     * on the model name (`src/llm/embedders/profile.ts`); `""` sends the query
     * as is.
     */
    queryTemplate: textTemplate.optional().describe("The text sent around a search query, with {text} for the query."),
    /**
     * Text sent to the model around each document at index time, as
     * `queryTemplate`. Part of the embedding fingerprint: changing it
     * re-embeds the index.
     */
    documentTemplate: textTemplate
      .optional()
      .describe(
        "The text sent around each document, with {text} for the document. Changing it embeds every asset again.",
      ),
    /**
     * Overrides the fixed in-flight request window (#954, added after field
     * evidence from multi-slot local servers). Bounded 1-16. Unset keeps
     * today's default: 1 for a loopback endpoint, 2 for a remote one
     * (`resolveEmbeddingConcurrency`, `src/llm/embedders/remote.ts`). Set it
     * only for an endpoint that genuinely serves parallel requests (llama.cpp
     * `--parallel N`, vLLM) — request SIZE (`batchSize`, `maxTokens`/
     * `contextLength`) remains the first throughput lever.
     */
    concurrency: positiveInt.max(16).optional().describe("How many embedding requests run at once, 1 to 16."),
  })
  .passthrough();
