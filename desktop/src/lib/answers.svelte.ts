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
  #read: (signal: AbortSignal) => Promise<T>;
  #reading: Promise<void> = Promise.resolve();
  #under = new AbortController();
  #posts = 0;

  constructor(read: (signal: AbortSignal) => Promise<T>) {
    this.#read = read;
  }
  /**
   * Reads it again, in place of a read that is under way. What is on screen stays until the new answer is there, and is
   * left alone when nothing changed.
   */
  refresh(): Promise<void> {
    this.#under.abort();
    this.#under = new AbortController();
    this.#reading = this.#take(this.#under.signal);
    return this.#reading;
  }
  /** akm gave a newer answer with a change it saved: it is shown at once, and a read that began before it is dropped. */
  take(next: T): void {
    this.#under.abort();
    this.#reading = Promise.resolve();
    this.#show(next);
    this.loading = false;
  }
  #show(next: T): void {
    if (JSON.stringify(next) !== JSON.stringify(this.current)) this.current = next;
    this.error = null;
    this.readAt = new Date();
  }
  /** Reads it again, unless a read is under way that began after the last change this page made. Settles with that read. */
  revisit(): Promise<void> {
    return this.loading && this.#posts === postsDone() ? this.#reading : this.refresh();
  }
  async shown() {
    if (this.current === undefined) await this.#reading;
  }
  async #take(signal: AbortSignal): Promise<void> {
    this.loading = true;
    this.#posts = postsDone();
    try {
      const next = await this.#read(signal);
      if (signal.aborted) return this.#reading;
      this.#show(next);
    } catch (cause) {
      if (signal.aborted) return this.#reading;
      this.error = cause;
    }
    this.loading = false;
  }
}

/** The answers read last, by address. They live as long as the window does, and are never written to disk. */
const kept = new Map<string, Answer<unknown>>();
const MOST = 200;
const keyOf = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params)}`;

/**
 * akm's answer for a page's `load`: the kept one at once, read again in the background, so that a page opens with what
 * it last showed and changes only where akm's answer has. `await` what the page cannot open without: `await shown(…)`.
 * Values of env files and secrets are read with a POST and never come here.
 */
export function ask<Path extends keyof GetResponses>(
  path: Path,
  params: Record<string, string> = {},
): Answer<StateResult<Path>> {
  const key = keyOf(path, params);
  const answer = (kept.get(key) ?? new Answer((signal) => apiState(path, params, signal))) as Answer<StateResult<Path>>;
  // The address used last goes to the end; the first is the one to forget.
  kept.delete(key);
  kept.set(key, answer);
  if (kept.size > MOST) kept.delete(kept.keys().next().value as string);
  void answer.revisit();
  return answer;
}

/** Asks for what is likely to be opened next, unless it is kept already. */
export function ahead(path: keyof GetResponses, params: Record<string, string> = {}): void {
  if (!kept.has(keyOf(path, params))) ask(path, params);
}
/** Drops an answer that no longer holds. A page that shows it keeps it until its `load` runs again. */
export function forget(path: keyof GetResponses, params: Record<string, string> = {}): void {
  kept.delete(keyOf(path, params));
}

/** A click must do something: after this long the page opens, with a place kept for each answer still to come. */
const PATIENCE_MS = 150;

/**
 * Settles when all of them have something to show, which for akm's reads is a few milliseconds, so that a page opens
 * whole. A slow one does not hold the page: `ui/Unread.svelte` stands where its answer will be.
 */
export async function shown(...answers: Pick<Shown, "shown">[]): Promise<void> {
  await Promise.race([
    Promise.all(answers.map((answer) => answer.shown())),
    new Promise((resolve) => setTimeout(resolve, PATIENCE_MS)),
  ]);
}
