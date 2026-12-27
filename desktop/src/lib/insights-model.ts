// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What Insights says about search and about accepted changes, as sentences. */

import { WINDOWS, type Window } from "./activity-address.ts";
import type { ActivityImpact } from "./activity-types";
import { plural } from "./format.ts";

/** Searches of a period, and how many of them found nothing. */
export interface Searches {
  searches: number;
  foundNothing: number;
}
const found = ({ searches, foundNothing }: Searches) => searches - foundNothing;
export const whole = (share: number) => `${Math.round(share * 100)}%`;
/** Fewer searches than this say nothing about a change: one more or less would move the share by ten points. */
const ENOUGH = 10;
/** A difference in points that is not worth a word. */
const SAME = 5;

/**
 * The share of searches that found something, and how it compares with the same time before. `twice` covers both
 * periods; null when it could not be read or is longer than akm keeps searches.
 */
export function searchVerdict(now: Searches, twice: Searches | null, window: Window) {
  if (!now.searches) return null;
  const before = twice && {
    searches: twice.searches - now.searches,
    foundNothing: twice.foundNothing - now.foundNothing,
  };
  const period = WINDOWS[window];
  const share = found(now) / now.searches;
  const counted = `${found(now).toLocaleString()} of ${plural(now.searches, "search", "searches")} in the last ${period}.`;
  let compared = "";
  if (before && before.searches >= ENOUGH && now.searches >= ENOUGH) {
    const earlier = found(before) / before.searches;
    const points = Math.round(share * 100) - Math.round(earlier * 100);
    compared =
      Math.abs(points) < SAME
        ? `About the same as in the ${period} before (${whole(earlier)}).`
        : `${points > 0 ? "Better" : "Worse"} than in the ${period} before (${whole(earlier)}).`;
  } else if (before) compared = `There are too few searches to compare with the ${period} before.`;
  return { share: whole(share), counted, compared };
}

/** What became of the changes that were accepted; null when none was decided. */
export function changesVerdict(summary: ActivityImpact["summary"], window: Window) {
  const { kept, reverted, checked } = summary;
  const accepted = kept + reverted;
  const period = `in the last ${WINDOWS[window]}`;
  if (!checked && !accepted) return null;
  if (!accepted) return { share: "", text: `No suggested change was accepted ${period}.` };
  return {
    share: whole(kept / accepted),
    text: `${kept.toLocaleString()} of ${plural(accepted, "accepted change")} ${period}. ${reverted ? `${reverted.toLocaleString()} ${reverted === 1 ? "was" : "were"} reverted.` : "None was reverted."}`,
  };
}

export const HARM: Record<string, string> = {
  reverted: "Reverted",
  reopened: "Rejected, then opened again",
  "risky-retirement": "Archived with a risk noted",
  "flag-after-change": "Rated badly after the change",
};
