// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { activity } from "akm-cli/workspace";

/** What Desktop's own `INDEX_SCHEMA_INCOMPATIBLE` means to its user: akm's text says "upgrade akm", and Desktop is akm. */
export const NEWER_INDEX_MESSAGE =
  "This library was upgraded by a newer AKM than the one built into this app. Update AKM Desktop to the latest release.";

/**
 * What a version difference between the host CLI and Desktop's engine asks of the person. A difference inside one release
 * line is informational; across lines, akm's own refusal (`INDEX_SCHEMA_INCOMPATIBLE`) is the real signal, so the advice
 * names the remedy for when it appears.
 */
export function skewAdvice(
  engine: string | undefined,
  host: string | undefined,
  version: ReturnType<typeof activity.hostVersion> | undefined,
): { kind: "none" | "info" | "act"; text: string } {
  const skew = version?.skew;
  if (skew !== "host-older" && skew !== "host-newer") return { kind: "none", text: "" };
  const where = `Host akm ${host} is ${skew === "host-older" ? "older" : "newer"} than this app's engine (${engine}).`;
  if (version?.sameReleaseLine)
    return {
      kind: "info",
      text: `${where} They are builds of the same release line, so nothing needs doing unless AKM Desktop reports an incompatible library.`,
    };
  return {
    kind: "act",
    text:
      skew === "host-older"
        ? `${where} If the library index changed, the CLI will ask you to upgrade: use Update CLI & plugins.`
        : `${where} If AKM Desktop says the library was upgraded by a newer AKM, update AKM Desktop.`,
  };
}

export const UNVERIFIED_RELEASE =
  "The release the update would install could not be verified. Use Check CLI & plugins and try again.";

/**
 * Why Update is held, said as the rule. akm updates the CLI and its plugins together, so the plugins wait with it.
 */
export function holdReason(engine: string | undefined, latestVersion: string | undefined): string {
  return `Update would move the CLI to ${latestVersion}, newer than the AKM built into this app (${engine}). The plugins update with the CLI, so Update is held until AKM Desktop can read what the CLI migrates.`;
}
