// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { setRoot } from "../src/lib/client.ts";
import { clearDraft, draftKey, hasStoredDrafts, readDraft, renameBundle, storeDraft } from "../src/lib/drafts.ts";

// Session storage as the browser exposes it: stored keys are the object's own keys.
const storage = Object.create({
  getItem(key) {
    return Object.hasOwn(this, key) ? this[key] : null;
  },
  setItem(key, value) {
    this[key] = String(value);
  },
  removeItem(key) {
    delete this[key];
  },
});
Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });

test("a bundle rename re-keys its file and ref drafts and leaves the drafts of other bundles alone", () => {
  const draft = (text) => ({ draft: text });
  const file = draftKey({ file: { bundle: "work", path: "knowledge/note.md" } });
  const ref = draftKey({ ref: "work//knowledge/note" });
  const other = draftKey({ ref: "work-archive//knowledge/note" });
  storeDraft(file, draft("file text"));
  storeDraft(ref, draft("ref text"));
  storeDraft(other, draft("other text"));

  renameBundle("work", "team");

  assert.equal(readDraft(file), null);
  assert.equal(readDraft(ref), null);
  assert.equal(readDraft(draftKey({ file: { bundle: "team", path: "knowledge/note.md" } }))?.draft, "file text");
  assert.equal(readDraft(draftKey({ ref: "team//knowledge/note" }))?.draft, "ref text");
  assert.equal(readDraft(other)?.draft, "other text");
});

test("the same file under two app paths has independent drafts", (t) => {
  t.after(() => setRoot(""));
  const key = () => draftKey({ file: { bundle: "personal", path: "notes/today.md" } });
  assert.equal(key(), "akm-desktop-editor:personal/notes/today.md");

  setRoot("/akm/a");
  storeDraft(key(), { draft: "A" });

  setRoot("/akm/b");
  assert.equal(readDraft(key()), null);
  assert.equal(hasStoredDrafts(), false);
  storeDraft(key(), { draft: "B" });
  renameBundle("personal", "team");
  const renamed = draftKey({ file: { bundle: "team", path: "notes/today.md" } });
  assert.equal(readDraft(renamed)?.draft, "B");
  clearDraft(renamed);
  assert.equal(hasStoredDrafts(), false);

  setRoot("/akm/a");
  assert.equal(readDraft(key())?.draft, "A");
});
