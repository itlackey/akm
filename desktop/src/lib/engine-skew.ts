// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { activity } from "akm-cli/workspace";

/** What Desktop's own `INDEX_SCHEMA_INCOMPATIBLE` means to its user: akm's text says "upgrade akm", and Desktop is akm. */
export const NEWER_INDEX_MESSAGE =
  "A newer akm has changed this library. Update AKM Desktop to open it.";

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
  const where = `akm on this computer is ${host}. AKM Desktop has ${engine}.`;
  if (version?.sameReleaseLine)
    return {
      kind: "info",
      text: `${where} They work together.`,
    };
  return {
    kind: "act",
    text:
      skew === "host-older"
        ? `${where} Update akm to keep using it in a terminal.`
        : `${where} Update AKM Desktop when it is offered.`,
  };
}

export const UNVERIFIED_RELEASE =
  "The new version could not be verified. Check for updates and try again.";

/**
 * Why Update is held, said as the rule. akm updates the CLI and its plugins together, so the plugins wait with it.
 */
export function holdReason(engine: string | undefined, latestVersion: string | undefined): string {
  return `akm ${latestVersion} is newer than the one in AKM Desktop (${engine}), so AKM Desktop has to be updated first.`;
}
