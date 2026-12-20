// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Leaf types for the append-only events stream (see `storage/events.ts`).
 *
 * Split out of `storage/events.ts` so that `storage/repositories/events-repository.ts`
 * (which `storage/events.ts` imports the value-level `insertEvent`/`readStateEvents`
 * from) does not need a type-only import back into `storage/events.ts` — that
 * back-edge is a static-graph cycle even though it is type-only. Consumers import the envelope from this leaf.
 */

export interface EventEnvelope {
  schemaVersion: 1;
  id: number;
  ts: string;
  eventType: string;
  ref?: string;
  metadata?: Record<string, unknown>;
}
