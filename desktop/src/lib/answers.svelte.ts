// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { apiState, type GetResponses, postsDone, type StateResult } from "./client";

/** What a page shows and can read again: one answer of akm's, or several that make one list. */
export interface Shown {
  /** Why the last read failed; what was shown before it stays. */
  readonly error: unknown;
  readonly loading: boolean;
  /** When it was last read. */
  readonly readAt: Date | undefined;
  /** Settles when there is something to show: an answer, kept or new, or the reason there is none. */
  shown(): Promise<void>;
  refresh(): Promise<void>;
}

/**
 * One answer of akm's, as a page shows it. It has the names of Kit's own `query` (`current`, `error`, `loading`,
 * `refresh`), which is experimental in Kit 3 and forgets its answer when the page that shows it closes.
 */
export class Answer<T> implements Shown {
  current = $state.raw<T>();
  error = $state.raw<unknown>(null);
  loading = $state(false);
  readAt = $state.raw<Date>();
  #read: () => Promise<T>;
  #reading: Promise<void> = Promise.resolve();
  #reads = 0;
  #posts = 0;

  constructor(read: () => Promise<T>, kept?: T) {
    this.#read = read;
    this.current = kept;
  }
  /** Reads it again. What is on screen stays until the new answer is there, and is left alone when nothing changed. */
  refresh(): Promise<void> {
    this.#reading = this.#take(++this.#reads);
    return this.#reading;
  }
  /** Reads it again, unless a read is under way that began after the last change this page made. */
  revisit(): void {
    if (!this.loading || this.#posts !== postsDone()) void this.refresh();
  }
  async shown() {
    if (this.current === undefined) await this.#reading;
  }
  async #take(mine: number): Promise<void> {
    this.loading = true;
    this.#posts = postsDone();
    try {
      const next = await this.#read();
      if (mine !== this.#reads) return this.#reading;
      if (JSON.stringify(next) !== JSON.stringify(this.current)) this.current = next;
      this.error = null;
      this.readAt = new Date();
    } catch (cause) {
      if (mine !== this.#reads) return this.#reading;
      this.error = cause;
    }
    this.loading = false;
  }
}

/** The answers read last, by address. They live as long as the window does, and are never written to disk. */
const kept = new Map<string, Answer<unknown>>();
const MOST = 200;

/**
 * akm's answer for a page's `load`: the kept one at once, read again in the background, so that a page opens with what
 * it last showed and changes only where akm's answer has. `await` what the page cannot open without: `await shown(…)`.
 * Values of env files and secrets are read with a POST and never come here.
 */
export function ask<Path extends keyof GetResponses>(
  path: Path,
  params: Record<string, string> = {},
): Answer<StateResult<Path>> {
  const key = `${path}?${new URLSearchParams(params)}`;
  const answer = (kept.get(key) ?? new Answer(() => apiState(path, params))) as Answer<StateResult<Path>>;
  // The address used last goes to the end; the first is the one to forget.
  kept.delete(key);
  kept.set(key, answer);
  if (kept.size > MOST) kept.delete(kept.keys().next().value as string);
  answer.revisit();
  return answer;
}

/** Settles when all of them have something to show. */
export async function shown(...answers: Shown[]): Promise<void> {
  await Promise.all(answers.map((answer) => answer.shown()));
}
