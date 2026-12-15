// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Identity-passthrough commands — registered here so the registry stays
// exhaustive. Each result object is already shaped at the
// command boundary; the registry just confirms there's no surprise
// command name slipping through.
import type { OutputShapeEntry } from "./registry";

// #484: stamp schemaVersion + shape discriminator on passthrough envelopes so
// third-party consumers can pin a schema version and dispatch on shape uniformly.
// #918: also stamp `ok: true` so a caller branching on `.ok` sees the same
// field on every success envelope that it sees on the `{ok:false,...}` error
// envelope. Never overwrites an existing `shape`, `schemaVersion`, or `ok`;
// a command whose exit code grades the outcome emits through
// `outputWithExitCode` (src/cli/shared.ts), which sets `ok` from that code.
function makeStampHandler(command: string) {
  return (result: unknown): unknown => {
    if (result === null || result === undefined) return result;
    if (typeof result !== "object" || Array.isArray(result)) return result;
    const obj = result as Record<string, unknown>;
    return {
      // `ok` first so it heads the printed envelope instead of trailing a
      // (possibly large) dump — the spread below still wins with `obj`'s own
      // `ok` value when present, only its position is fixed here.
      ok: obj.ok ?? true,
      ...obj,
      shape: obj.shape ?? command,
      schemaVersion: obj.schemaVersion ?? 1,
    };
  };
}

const PASSTHROUGH_COMMANDS = [
  "add",
  "agent-result",
  "backups-prune",
  "bundle-create",
  "bundle-push",
  "bundle-rename",
  "bundle-show",
  "bundle-status",
  "clone",
  "command-dry-run",
  "config",
  "config-diff",
  "curate-pack",
  "env-create",
  "env-export",
  "env-remove",
  "feedback",
  "extract",
  "health",
  "improve",
  "improve-judge",
  "improve-report",
  "judge",
  "judge-list",
  "judge-schema",
  "import",
  "index",
  "info",
  "lint",
  "list",
  "metrics",
  "doctor metrics usage",
  "models",
  "models-set",
  "proposal-accept-batch",
  "proposal-drain",
  "proposal-reject-batch",
  "proposal-reopen-batch",
  "proposal-revert",
  "registry-add",
  "registry-list",
  "registry-remove",
  "remember",
  "remove",
  "rules",
  "secret-remove",
  "secret-set",
  "setup",
  "sync",
  "task-add",
  "task-disable",
  "task-dispatch",
  "task-doctor",
  "task-enable",
  "task-explain",
  "task-history",
  "task-prune",
  "task-run",
  "task-sync",
  "task-sync-dry-run",
  "update",
  "upgrade",
  "workflow-abandon",
  "workflow-create",
  "workflow-list",
  "workflow-plan",
  "workflow-resume",
  "workflow-run",
  "workflow-status",
] as const;

export const passthroughShapes: OutputShapeEntry[] = PASSTHROUGH_COMMANDS.map((command) => ({
  command,
  handler: makeStampHandler(command),
}));
