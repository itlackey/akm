// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The configured bundles and their settings, and the actions that add, remove, update, rename or configure one. */

import { z } from "zod";
import { setConfigValue } from "../commands/config";
import { readIndexStats, readSemanticSearch } from "../commands/sources/info";
import { akmListSources } from "../commands/sources/installed-stashes";
import { syncOne } from "../commands/sources/sync";
import { loadConfig, mutateConfig } from "../core/config/config";
import { UsageError } from "../core/errors";
import { isGitBackedStash } from "../core/git-path-safety";
import { getDbPath } from "../core/paths";
import { inspectWriteTarget } from "../core/write-source";
import type { IndexResponse } from "../indexer/indexer";
import { deriveSemanticProviderFingerprint } from "../indexer/materialize-embeddings";
import { resolveSourceEntries } from "../indexer/search/search-source";
import { effectiveEmbedding } from "../llm/embedders/connection";
import { parseRegistryRef } from "../registry/resolve";
import { STARTER_SOURCE } from "../setup/registry-stash-loader";
import { readBundleGitStatus } from "../sources/providers/git-read";
import { closeDatabase, openReadonlyExistingDatabase } from "../storage/repositories/index-connection";
import { getEmbeddableEntryCount } from "../storage/repositories/index-entries-repository";
import { getEmbeddingCount } from "../storage/repositories/index-vec-repository";
import { InvalidCommandResponse, runCli } from "./cli-child";
import { interactive } from "./lease";
import { configSources, preserveUnrelatedConfig, tryStashDir, workingStashDir } from "./readers";

/**
 * One name for where a bundle comes from, parsed by the code `bundle add` uses: the same repository or package gives
 * the same identity however its address is written. Null for a folder, a website, or an address that does not parse.
 */
function sourceIdentity(source: { kind: string; locator: string }): string | null {
  if (source.kind !== "git" && source.kind !== "npm") return null;
  try {
    return parseRegistryRef(source.locator).id;
  } catch {
    return null;
  }
}

/** The folder a bundle's files are in, for a host that opens one of them: `list` also asks git about every bundle. */
export function folder(input: { bundle: string }): string | null {
  const source = resolveSourceEntries().find((entry) => entry.bundleId === input.bundle);
  return source?.unresolved ? null : (source?.path ?? null);
}

/** `git: false` leaves out what git says of each bundle, which takes several commands a bundle. */
export async function list({ git = true }: { git?: boolean } = {}) {
  const config = loadConfig();
  const listing = await akmListSources({ stashDir: tryStashDir() ?? "" });
  const sourceOf = configSources();
  const cards = await Promise.all(
    listing.sources.map(async (source) => ({
      name: source.name,
      kind: source.kind,
      default: source.default,
      source: source.source,
      identity: sourceIdentity(source.source),
      path: source.path ?? null,
      writable: source.writable,
      // Whether akm would accept a write to this bundle now, and the sentence why not: the write path's own checks.
      writeBlocker: inspectWriteTarget(config, source.name).blocker,
      enabled: config.bundles?.[source.name]?.enabled !== false,
      writableSetting: config.bundles?.[source.name]?.writable,
      adapter: source.adapter,
      detected: source.detected,
      root: config.bundles?.[source.name]?.root ?? ".",
      settingsSource: sourceOf(["bundles", source.name]),
      version: source.version ?? null,
      exists: source.status.exists,
      itemCount: source.itemCount,
      byType: source.byType,
      inGit: source.path !== undefined && isGitBackedStash(source.path),
      git: git && source.path ? await readBundleGitStatus(source.path) : null,
    })),
  );

  const stashDir = workingStashDir(config);
  const listed = cards.find((card) => card.path === stashDir);
  const workingStash = stashDir
    ? { path: stashDir, git: listed ? listed.git : git ? await readBundleGitStatus(stashDir) : null }
    : null;

  // The default bundle is the working stash when one is configured: list it first.
  cards.sort((a, b) => Number(b.default) - Number(a.default));

  const indexStats = readIndexStats(getDbPath());
  let embeddingCount: number | null = null;
  let embeddableCount = 0;
  try {
    const db = openReadonlyExistingDatabase(getDbPath());
    if (db) {
      try {
        // The same two counts akm's own readiness test compares: the current model's vectors, the embeddable entries.
        embeddingCount = getEmbeddingCount(db, deriveSemanticProviderFingerprint(effectiveEmbedding(config)));
        embeddableCount = getEmbeddableEntryCount(db);
      } finally {
        closeDatabase(db);
      }
    }
  } catch {
    // An index without an embeddings table (older layout) has none.
  }
  return {
    defaultBundle: config.defaultBundle ?? null,
    defaultWriteTarget: config.defaultWriteTarget ?? null,
    // Where a write goes when no bundle is named, and why none does (`name: null`) or why it would be refused.
    writeTarget: inspectWriteTarget(config),
    starter: { source: STARTER_SOURCE, identity: sourceIdentity({ kind: "git", locator: STARTER_SOURCE }) },
    bundles: cards,
    workingStash,
    index: {
      entryCount: indexStats.entryCount,
      byType: indexStats.byType,
      lastBuiltAt: indexStats.lastBuiltAt,
      hasEmbeddings: indexStats.hasEmbeddings,
      embeddingCount,
      embeddingCoverage:
        embeddingCount !== null && embeddableCount > 0 ? Math.min(1, embeddingCount / embeddableCount) : null,
      semanticSearch: readSemanticSearch(config, getDbPath()),
      ...(indexStats.unavailable ? { unavailable: indexStats.unavailable } : {}),
      ...(indexStats.unreadable ? { unreadable: indexStats.unreadable } : {}),
    },
  };
}

function name(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim()) throw new UsageError(`${key} is required.`);
  return value.trim();
}

/** A target, not a command option: the value goes to the CLI as an argument. */
function positional(value: unknown, key: string): string {
  const text = name(value, key);
  if (text.startsWith("-"))
    throw new UsageError(
      `${key} must be a target, not a command option. Use ./ for a relative path beginning with a dash.`,
    );
  return text;
}

function configured(bundle: string): string {
  if (!Object.hasOwn(loadConfig().bundles ?? {}, bundle))
    throw new UsageError(`No configured bundle named "${bundle}".`);
  return bundle;
}

export async function add(input: { source: string; name?: string; writable?: boolean }) {
  preserveUnrelatedConfig();
  const args = ["bundle", "add", positional(input.source, "source")];
  if (typeof input.name === "string" && input.name.trim()) args.push(`--name=${input.name.trim()}`);
  if (input.writable === true) args.push("--writable");
  return runCli(args);
}

export async function remove(input: { bundle: string; confirm: boolean }) {
  preserveUnrelatedConfig();
  if (input.confirm !== true) throw new UsageError("Confirm removal of this configured bundle first.");
  return runCli(["bundle", "remove", "--yes", "--", configured(name(input.bundle, "bundle"))]);
}

/** Writes only the lockfile, so it never passes config through the sanitizer. */
export async function update(input: { bundle: string }) {
  return runCli(["bundle", "update", "--", configured(name(input.bundle, "bundle"))]);
}

const indexResponse = z.looseObject({
  totalEntries: z.number(),
  mode: z.enum(["full", "incremental"]),
  warnings: z.array(z.string()).optional(),
  moves: z
    .looseObject({
      moved: z.array(z.looseObject({ from: z.string(), to: z.string() })),
      unpaired: z.number(),
    })
    .optional(),
}) satisfies z.ZodType<Pick<IndexResponse, "totalEntries" | "mode" | "warnings" | "moves">>;

/**
 * `akm index`: the incremental build. It pairs a file renamed or moved on disk with the asset it was and carries the
 * asset's history to the new ref (`moves` in the result), which the write-path index refresh does not do.
 */
export async function index() {
  const parsed = indexResponse.safeParse(await runCli(["index"]));
  if (!parsed.success) throw new InvalidCommandResponse();
  return parsed.data;
}

// The child may have committed the rename before it prints its plan. Keep the full result, but check
// the fields a host uses to find the renamed bundle and report the follow-up it needs.
const renameResponse = z.looseObject({
  oldId: z.string(),
  newId: z.string(),
  index: z.looseObject({ entries: z.number() }),
  contentRefs: z.array(z.string()),
  activeWorkflowRuns: z.array(z.looseObject({ id: z.string() })),
  nativeSchedulerRows: z.array(z.string()),
  taskSync: z.looseObject({ ok: z.boolean() }).optional(),
});

/** A dry run returns the plan and writes nothing. */
export async function rename(input: { bundle: string; name: string; dryRun?: boolean }) {
  if (input.dryRun !== true) preserveUnrelatedConfig();
  const result = await runCli([
    "bundle",
    "rename",
    ...(input.dryRun === true ? ["--dry-run"] : []),
    "--",
    name(input.bundle, "bundle"),
    name(input.name, "name"),
  ]);
  const parsed = renameResponse.safeParse(result);
  if (!parsed.success) throw new InvalidCommandResponse();
  return parsed.data;
}

export function setSettings(input: { bundle?: string; enabled?: boolean; writable?: boolean }) {
  // Without a bundle there is nothing to change.
  if (input.bundle === undefined) return { saved: false };
  const result = mutateConfig((current) => {
    let updated = current;
    const bundle = name(input.bundle, "bundle");
    const entry = current.bundles?.[bundle];
    if (!entry || !Object.hasOwn(current.bundles ?? {}, bundle))
      throw new UsageError(`No configured bundle named "${bundle}".`);
    for (const key of ["enabled", "writable"] as const) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== "boolean") throw new UsageError(`${key} must be a boolean.`);
      updated = setConfigValue(updated, `bundles.${bundle}.${key}`, String(input[key]));
    }
    // Only a write can drop credentials, so a request that changes nothing is never refused.
    if (updated !== current) preserveUnrelatedConfig(current);
    return updated;
  });
  return { saved: result.written };
}

/**
 * `akm sync` for one bundle: commit every unignored change inside it, and push when it is writable with a remote. Says what it
 * did: the commit, whether it was pushed, or why nothing was committed (`reason`).
 */
export async function commit(input: { bundle: string; message?: string; push?: boolean }) {
  const bundle = configured(name(input.bundle, "bundle"));
  const message = typeof input.message === "string" && input.message.trim() ? input.message.trim() : undefined;
  return interactive("ui-bundle-commit", async () => ({
    bundle,
    ...(await syncOne({ name: bundle, message, push: input.push })),
  }));
}

export { pull, push, status } from "./bundle-git";
export { checkouts, removeCheckout } from "./checkouts";
export { commit as sync };
