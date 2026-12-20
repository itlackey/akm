// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import semver from "semver";
import { pkgVersion } from "../version";

type Skew = "unknown" | "same" | "host-older" | "host-newer";

/** Compare the installed host CLI and its upgrade plan with the version of AKM serving this workspace. */
export function hostVersion(input: { installed?: string; latestVersion?: string; updateAvailable?: boolean }) {
  const current = semver.parse(pkgVersion);
  const installed = semver.parse(input.installed?.trim() ?? "");
  const candidate = semver.parse(input.latestVersion?.trim() ?? "");
  const installedOrder = current && installed ? installed.compare(current) : null;
  const candidateOrder = current && candidate ? candidate.compare(current) : null;
  const skew: Skew =
    installedOrder === null
      ? "unknown"
      : installedOrder === 0
        ? "same"
        : installedOrder < 0
          ? "host-older"
          : "host-newer";
  return {
    skew,
    sameReleaseLine: Boolean(
      current && installed && current.major === installed.major && current.minor === installed.minor,
    ),
    releaseLine: current ? `${current.major}.${current.minor}` : undefined,
    within: candidateOrder === null ? undefined : candidateOrder <= 0,
    updateHeld: input.updateAvailable === true && candidateOrder !== null && candidateOrder > 0,
  };
}
