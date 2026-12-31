// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { rethrowIfTestIsolationError } from "../../core/errors";
import { resolveAgentIdentity } from "../../integrations/harnesses/agent-identity";
import type { Database } from "../../storage/database";
import {
  type UsageEvent,
  type UsageEventSource,
  writeUsageEvent,
} from "../../storage/repositories/usage-events-repository";

const USAGE_EVENT_SOURCES = new Set<UsageEventSource>(["user", "improve", "task", "audit", "unknown"]);

/**
 * Resolve subprocess provenance without treating an invalid value as user
 * demand.
 *
 * `fallback` is what an unset/empty ambient value resolves to — it defaults to `"user"`.
 * A caller that
 * already knows the invocation's provenance (the task runner, threading its
 * `ExecutionProvenanceContext`) passes its resolved value as the fallback
 * instead, so a recognized ambient `AKM_EVENT_SOURCE` still wins everywhere it
 * won before, and only the *default* changes.
 */
export function resolveUsageEventSource(
  env: Record<string, string | undefined> = process.env,
  fallback: UsageEventSource = "user",
): UsageEventSource {
  const raw = env.AKM_EVENT_SOURCE;
  if (raw === undefined || raw === "") return fallback;
  return USAGE_EVENT_SOURCES.has(raw as UsageEventSource) ? (raw as UsageEventSource) : "unknown";
}

/**
 * Insert a usage event into the database. Fire-and-forget: errors are
 * silently caught so callers are never blocked or disrupted.
 */
export function insertUsageEvent(db: Database, event: UsageEvent): void {
  try {
    insertUsageEventStrict(db, event);
  } catch (error) {
    rethrowIfTestIsolationError(error);
    /* fire-and-forget: silently ignore errors */
  }
}

/**
 * The metadata a usage event is stored with: the caller's, plus `agent: { harness, session? }` when the environment
 * names the agent harness akm runs under (the same resolution workflow runs record). A caller's own `agent` key wins,
 * and metadata that is not a JSON object is stored as given.
 */
export function withAgentIdentity(metadata: string | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  const { harness, sessionId } = resolveAgentIdentity(env);
  if (!harness) return metadata ?? null;
  let parsed: Record<string, unknown> = {};
  if (metadata) {
    try {
      const value: unknown = JSON.parse(metadata);
      if (!value || typeof value !== "object" || Array.isArray(value)) return metadata;
      parsed = value as Record<string, unknown>;
    } catch {
      return metadata;
    }
  }
  return JSON.stringify({ agent: { harness, ...(sessionId ? { session: sessionId } : {}) }, ...parsed });
}

/**
 * Insert the usage events of one command in one transaction: one commit, however many results it returned, and one wait
 * when another process is writing. Errors are silently caught, as in {@link insertUsageEvent}.
 */
export function insertUsageEvents(db: Database, events: readonly UsageEvent[]): void {
  try {
    db.transaction(() => {
      for (const event of events) insertUsageEventStrict(db, event);
    })();
  } catch (error) {
    rethrowIfTestIsolationError(error);
    /* fire-and-forget: silently ignore errors */
  }
}

/** Insert a usage event and let a failed write throw, for callers whose record is the event itself. */
export function insertUsageEventStrict(db: Database, event: UsageEvent): void {
  writeUsageEvent(db, event, withAgentIdentity(event.metadata));
}
