// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

interface PendingEmbeddings {
  /** The bundle's directory, or the id of one that has none. */
  readonly library: string | { bundleId: string };
  readonly refs: Set<string>;
}

/**
 * The refs whose rows akm's own writes recorded since their vectors were last made (`embedPendingWrites`), by the id
 * of the bundle that holds them. Kept apart from that code so that a command which wrote nothing need not load it.
 */
const byBundle = new Map<string, PendingEmbeddings>();

export function addPendingEmbedding(bundle: string, library: PendingEmbeddings["library"], ref: string): void {
  const pending = byBundle.get(bundle) ?? { library, refs: new Set<string>() };
  pending.refs.add(ref);
  byBundle.set(bundle, pending);
}

export function hasPendingEmbeddings(): boolean {
  return byBundle.size > 0;
}

export function takePendingEmbeddings(): PendingEmbeddings[] {
  const taken = [...byBundle.values()];
  byBundle.clear();
  return taken;
}
