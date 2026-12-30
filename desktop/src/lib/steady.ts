// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * For a `$derived.by`: a value worked out again that comes out the same stays the one it was. What hangs on it, a
 * drawing or where its camera stands, is then left alone when an answer was read again and changed something else.
 */
export function steady<T>(read: () => T): () => T {
  let kept: T, text: string | undefined;
  return () => {
    const next = read();
    const now = JSON.stringify(next);
    if (now !== text) [kept, text] = [next, now];
    return kept;
  };
}
