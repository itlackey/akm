// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Answer, ask } from "../answers.svelte";
import { apiState } from "../client";
import type { ProposalQueue } from "../types";

/** As many as Review lists; the rest follow as they are decided. */
const LIMIT = "200";

const pending = new Answer((signal) => apiState("/proposals", { status: "pending", limit: LIMIT }, signal));
/**
 * The changes that wait for a decision: the one answer behind Home, Review and the count beside Review in the sidebar,
 * so that they cannot disagree.
 */
export function askPending(): Answer<ProposalQueue> {
  pending.revisit();
  return pending;
}

/** The list Review shows. With no filter, that of what waits is the one everybody shows. */
export function askQueue(recent: boolean, filters: Record<string, string>): Answer<ProposalQueue> {
  const chosen = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""));
  if (!recent && !Object.keys(chosen).length) return askPending();
  return ask("/proposals", { ...chosen, status: recent ? "recent" : "pending", limit: LIMIT });
}
