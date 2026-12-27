// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  ApiError,
  api,
  apiPost,
  assetSource,
  matchesAssetRef,
  saveContent,
  title,
  toggleSelection,
} from "../src/lib/client.ts";

test("Library selection matches canonical refs but never the same path in another bundle", () => {
  const local = { ref: "knowledge/guide", origin: "personal" };
  assert.equal(matchesAssetRef(local, "personal//knowledge/guide", "personal"), true);
  assert.equal(matchesAssetRef(local, "knowledge/guide", "personal"), true);
  assert.equal(matchesAssetRef(local, "shared//knowledge/guide", "personal"), false);
  assert.equal(matchesAssetRef({ ref: "shared//knowledge/guide" }, "knowledge/guide", "personal"), false);
  assert.equal(matchesAssetRef({ ref: "knowledge/guide" }, "personal//knowledge/guide", ""), false);
});

test("asset bodies follow the current AKM UI contract, including command and agent bodies", () => {
  assert.equal(assetSource({ content: "# Knowledge" }), "# Knowledge");
  assert.equal(assetSource({ template: "Review $ARGUMENTS" }), "Review $ARGUMENTS");
  assert.equal(assetSource({ prompt: "You are a reviewer." }), "You are a reviewer.");
  assert.equal(assetSource({ content: "", template: "Fallback" }), "Fallback");
  assert.equal(assetSource({ content: "First", template: "Second", prompt: "Third" }), "First");
  assert.equal(assetSource(), "");
});

test("human titles use actual title metadata, then readable name/ref fallback", () => {
  assert.equal(title({ ref: "personal//knowledge/restore-laptop" }), "restore laptop");
  assert.equal(title({ ref: "knowledge/file", metadata: { title: "Restore your laptop" } }), "Restore your laptop");
  assert.equal(title({ ref: "knowledge/file", metadata: { title: { unsafe: true } } }), "file");
  assert.equal(title(), "Untitled asset");
});
test("save keeps untouched bytes and uniform CRLF; never changes mixed line endings incidentally", () => {
  assert.equal(saveContent("a\r\nb\r\n", "a\nb\n"), "a\r\nb\r\n");
  assert.equal(saveContent("a\r\nb\r\n", "new\nb\n"), "new\r\nb\r\n");
  assert.equal(saveContent("a\r\nb\n", "new\nb\n"), "new\nb\n");
});
test("comparison selection has exactly two slots and removal preserves the other", () => {
  assert.deepEqual(toggleSelection(["a"], "b", 2), ["a", "b"]);
  assert.deepEqual(toggleSelection(["a", "b"], "c", 2), ["a", "b"]);
  assert.deepEqual(toggleSelection(["a", "b"], "a", 2), ["b"]);
});
test("transport unwraps the original AKM envelope once and encodes ref parameters", async (t) => {
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/asset?ref=personal%2F%2Fknowledge%2Fone");
    assert.deepEqual(options, {});
    return Response.json({ ok: true, data: { asset: { ref: "personal//knowledge/one" } } });
  };
  assert.deepEqual(await api("/asset", { ref: "personal//knowledge/one" }), {
    asset: { ref: "personal//knowledge/one" },
  });
});
test("conflict error retains structured code needed by the draft recovery flow", async (t) => {
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async () =>
    Response.json({ ok: false, code: "ASSET_CONTENT_CHANGED", error: "Changed on disk" }, { status: 409 });
  await assert.rejects(
    apiPost("/desktop/file/save", { content: "draft" }),
    (error) => error instanceof ApiError && error.code === "ASSET_CONTENT_CHANGED" && error.status === 409,
  );
});

test("a host denial preserves its error and code without an AKM success envelope", async (t) => {
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async () => Response.json({ code: "DENIED", error: "Access revoked" }, { status: 401 });
  await assert.rejects(
    apiPost("/desktop/file/save", { content: "draft" }),
    (error) => error instanceof ApiError && error.code === "DENIED" && error.message === "Access revoked",
  );
});

test("an empty command payload still sends POST", async (t) => {
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/session/logout");
    assert.equal(options.method, "POST");
    assert.equal(options.body, "{}");
    return Response.json({ ok: true });
  };
  assert.deepEqual(await apiPost("/session/logout", undefined), { ok: true });
});

test("a success response must carry the route envelope", async (t) => {
  const original = globalThis.fetch;
  t.after(() => (globalThis.fetch = original));
  globalThis.fetch = async () => Response.json({ ok: true, asset: { name: "Unwrapped" } });
  await assert.rejects(
    api("/asset"),
    (error) => error instanceof ApiError && error.message.includes("invalid response"),
  );
});
