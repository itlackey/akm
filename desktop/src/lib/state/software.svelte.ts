// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { untrack } from "svelte";
import { Answer } from "../answers.svelte";
import { api, apiPost, type GetResult } from "../client";
import { waitUntilIdle } from "../software-model";

export type SoftwareSnapshot = GetResult<"/desktop/software">;
export interface Outcome {
  error?: string;
  errorDetail?: string;
  receipt?: string;
}

/** The server keeps what its last check of this computer found; reading it runs no program. */
const snapshot = new Answer((signal) => api("/desktop/software", {}, signal));
export function askSoftware(): Answer<SoftwareSnapshot> {
  snapshot.revisit();
  return snapshot;
}

/** Host software as the server reports it, shared by Settings → Software and first-run setup. */
class Software {
  readonly data = $derived(snapshot.current ?? null);
  /** Why the last action could not be started. */
  error = $state("");
  submitting = $state(false);
}
export const software = new Software();
/** The actions somebody here waits for: they read the snapshot themselves. */
let awaited = $state(0);

/** Something is going on that ends by itself: an action on this computer, or an update of the app. */
function busy(): boolean {
  const { host, desktop } = software.data ?? {};
  return (
    (host !== undefined && host.phase !== "idle") ||
    desktop?.menu?.busy === true ||
    ["checking", "downloading"].includes(desktop?.update?.state ?? "")
  );
}

/** Start a software action. Host actions run in the background; the snapshot shows their progress. */
export async function actSoftware(action: string, details: Record<string, unknown> = {}) {
  software.submitting = true;
  software.error = "";
  try {
    await apiPost("/desktop/software", { action, ...details });
    await snapshot.refresh();
  } catch (cause) {
    software.error = (cause as Error).message;
  } finally {
    software.submitting = false;
  }
}

/**
 * Save one Desktop choice (the update or plugin channel) and show the state it leads to. The result says whether the
 * running app has it (`applied: false`: saved, but not reached the updater yet), or is undefined when it was not saved.
 */
export async function savePreference(key: "updateChannel" | "pluginChannel", value: string) {
  software.error = "";
  try {
    const saved = await apiPost("/desktop/preferences", { [key]: value });
    await snapshot.refresh();
    return saved;
  } catch (cause) {
    software.error = (cause as Error).message;
    return undefined;
  }
}

/** Run a host action and wait for it to finish; what it ended with is the server's receipt or error. */
export async function runSoftware(action: string, details: Record<string, unknown> = {}): Promise<Outcome> {
  awaited++;
  try {
    await actSoftware(action, details);
    if (software.error) return { error: software.error };
    // Losing the status connection is not the operation's outcome: it was not cancelled and may still be running.
    const connected = await waitUntilIdle(
      async () => {
        await snapshot.refresh();
        return !snapshot.error;
      },
      () => Boolean(software.data && software.data.host.phase !== "idle"),
      () => new Promise((resolve) => setTimeout(resolve, 500)),
    );
    if (!connected) return { error: "AKM Desktop lost track of this. It may still be running." };
    const { error, errorDetail, receipt } = software.data?.host ?? {};
    return { error, errorDetail, receipt };
  } finally {
    awaited--;
  }
}

/**
 * For a view of the software, as it starts: checks this computer when nobody has since the server started, and reads
 * the snapshot again while something is going on.
 */
export function followSoftware() {
  $effect(() => {
    const host = software.data?.host;
    if (host && !host.cli && !host.error && host.phase === "idle") untrack(() => void actSoftware("check"));
  });
  $effect(() => {
    if (!busy() || awaited) return;
    const timer = setInterval(() => void snapshot.revisit(), 1000);
    return () => clearInterval(timer);
  });
}
