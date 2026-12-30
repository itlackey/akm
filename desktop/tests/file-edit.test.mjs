// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { launchFixture } from "./support.mjs";

const value = (result) => {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body.data;
};
const read = (app, query) => app.call(`/api/desktop/file?${new URLSearchParams(query)}`);
const save = (app, body) => app.call("/api/desktop/file/save", body);
const skillFile = "skills/backup-check/scripts/check.sh";

test("a skill support file is read and saved with plain file operations; the mode survives", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  const file = path.join(app.root, "personal", skillFile);
  await fs.chmod(file, 0o777);
  const source = value(await read(app, { bundle: "personal", file: skillFile }));
  assert.equal(source.content, '#!/bin/sh\nprintf "Synthetic only\\n"\n');
  assert.equal(source.ref, undefined, "a support file is no asset");
  const saved = value(
    await save(app, {
      bundle: "personal",
      file: skillFile,
      revision: source.revision,
      content: `${source.content}# edited\n`,
    }),
  );
  assert.equal(saved.unchanged, false);
  assert.match(await fs.readFile(file, "utf8"), /# edited/);
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o777);
  assert.deepEqual(
    (await fs.readdir(path.dirname(file))).filter((name) => name.endsWith(".tmp")),
    [],
    "the atomic write leaves no temporary file",
  );
  // The same text is a no-op.
  const again = value(await read(app, { bundle: "personal", file: skillFile }));
  assert.equal(saved.revision, again.revision, "the receipt identifies the saved bytes");
  assert.equal(
    value(await save(app, { bundle: "personal", file: skillFile, revision: again.revision, content: again.content }))
      .unchanged,
    true,
  );
});

test("one read opens a document: its asset, its file and its properties, as their own routes give them", async (t) => {
  const app = await launchFixture({
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "personal/env"), { recursive: true });
      await fs.writeFile(path.join(fixture.root, "personal/env/prod.env"), "TOKEN=synthetic\n");
      await fs.writeFile(path.join(fixture.root, "personal/todo.txt"), "one\n");
      await fs.writeFile(path.join(fixture.root, "personal/knowledge/picture.md"), Buffer.from([0, 1, 2]));
      await fs.writeFile(
        path.join(fixture.root, "personal/knowledge/remote.md"),
        "---\ndescription: x\nsource: https://user:synthetic@example.com/x\n---\nhttps://user:synthetic@example.com/x\n",
      );
    },
  });
  t.after(() => app.stop());
  const open = (query) => app.call(`/api/desktop/document?${new URLSearchParams(query)}`);
  for (const ref of ["personal//knowledge/restore-laptop", "personal//knowledge/remote"]) {
    const document = value(await open({ ref }));
    const file = value(await read(app, { ref }));
    assert.deepEqual(document.asset, value(await app.call(`/api/asset?${new URLSearchParams({ ref })}`)));
    assert.deepEqual(document.file, file);
    assert.deepEqual(
      document.properties,
      value(
        await app.call("/api/documents/frontmatter", { bundle: file.bundle, path: file.file, content: file.content }),
      ),
    );
    const folder = value(await app.call("/api/bundles/files?bundle=personal&path=knowledge"));
    const entry = folder.entries.find((one) => one.path === file.file);
    assert.deepEqual(
      value(await open({ bundle: file.bundle, file: file.file })),
      { ...document, entry },
      "by its place, as its folder lists it",
    );
  }
  const remote = value(await open({ ref: "personal//knowledge/remote" }));
  assert.match(remote.file.content, /user:synthetic@/, "the file's text is what it holds");
  assert.doesNotMatch(JSON.stringify([remote.asset, remote.properties]), /user:synthetic@/);

  const plain = value(await open({ bundle: "personal", file: "todo.txt" }));
  assert.equal(plain.asset, null);
  assert.deepEqual(plain.file, value(await read(app, { bundle: "personal", file: "todo.txt" })));
  assert.equal(plain.properties.markdown, false);

  for (const query of [
    { ref: "personal//env/prod.env" },
    { bundle: "personal", file: "env/prod.env" },
    { bundle: "personal", file: "knowledge/../env/prod.env" },
  ]) {
    const secret = value(await open(query));
    assert.equal(secret.asset.redacted, true);
    assert.deepEqual([secret.file, secret.properties], [null, null]);
    assert.doesNotMatch(JSON.stringify(secret), /synthetic/);
  }
  // One that akm has not indexed yet is protected all the same.
  await fs.writeFile(path.join(app.root, "personal/env/new.env"), "TOKEN=synthetic\n");
  const unindexed = value(await open({ bundle: "personal", file: "env/new.env" }));
  assert.equal(unindexed.entry.protected, true);
  assert.equal(unindexed.file, null);
  assert.doesNotMatch(JSON.stringify(unindexed), /synthetic/);
  const binary = value(await open({ bundle: "personal", file: "knowledge/picture.md" }));
  assert.deepEqual([binary.file, binary.properties], [null, null]);
  assert.equal(binary.fileError.message, "This is not a text file.");
  for (const file of ["knowledge/missing.md", "../shared/knowledge/shared-backup.md"]) {
    const refused = value(await open({ bundle: "personal", file }));
    assert.deepEqual([refused.asset, refused.entry, refused.file], [null, null, null], file);
    assert.ok(refused.fileError.message, file);
  }
  assert.equal((await open({ ref: "personal//knowledge/missing" })).status, 404);
});

test("a file that is no asset, outside every asset directory, is editable too", async (t) => {
  const app = await launchFixture({
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "personal/notes"));
      await fs.writeFile(path.join(fixture.root, "personal/notes/todo.txt"), "one\n");
    },
  });
  t.after(() => app.stop());
  const source = value(await read(app, { bundle: "personal", file: "notes/todo.txt" }));
  value(
    await save(app, {
      bundle: "personal",
      file: "notes/todo.txt",
      revision: source.revision,
      content: "one\ntwo\n",
      unrelated: "ignored",
    }),
  );
  assert.equal(await fs.readFile(path.join(app.root, "personal/notes/todo.txt"), "utf8"), "one\ntwo\n");
});

test("a save over bytes that changed since they were read is refused and writes nothing", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  const file = path.join(app.root, "personal", skillFile);
  const source = value(await read(app, { bundle: "personal", file: skillFile }));
  await fs.appendFile(file, "# someone else\n");
  const stale = await save(app, {
    bundle: "personal",
    file: skillFile,
    revision: source.revision,
    content: "overwrite\n",
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "ASSET_CONTENT_CHANGED");
  assert.match(await fs.readFile(file, "utf8"), /someone else/);
  assert.doesNotMatch(await fs.readFile(file, "utf8"), /overwrite/);
});

test("a link or path that leaves the bundle is refused; protected files have their own view", async (t) => {
  const app = await launchFixture({
    configureFixture: async (fixture) => {
      await fs.writeFile(path.join(fixture.root, "outside.md"), "outside\n");
      await fs.symlink(path.join(fixture.root, "outside.md"), path.join(fixture.root, "personal/knowledge/escape.md"));
      await fs.mkdir(path.join(fixture.root, "personal/env"));
      await fs.writeFile(path.join(fixture.root, "personal/env/prod.env"), "TOKEN=synthetic\n");
      await fs.mkdir(path.join(fixture.root, "personal/projects/x/secrets"), { recursive: true });
      await fs.mkdir(path.join(fixture.root, "personal/projects/x/env"));
      await fs.writeFile(path.join(fixture.root, "personal/projects/x/secrets/token"), "synthetic-token\n");
      await fs.writeFile(path.join(fixture.root, "personal/projects/x/env/prod.env"), "TOKEN=nested\n");
      await fs.symlink(
        path.join(fixture.root, "personal/projects/x/secrets/token"),
        path.join(fixture.root, "personal/knowledge/nested-token.md"),
      );
      await fs.symlink(
        path.join(fixture.root, "personal/env/prod.env"),
        path.join(fixture.root, "personal/knowledge/prod.md"),
      );
    },
  });
  t.after(() => app.stop());
  for (const file of [
    "knowledge/escape.md",
    "../shared/knowledge/shared-backup.md",
    path.join(app.root, "outside.md"),
    "env/prod.env",
    "knowledge/../env/prod.env",
    "knowledge/prod.md",
    "projects/x/secrets/token",
    "projects/x/env/prod.env",
    "knowledge/nested-token.md",
  ]) {
    assert.equal((await read(app, { bundle: "personal", file })).status, 400, file);
    assert.equal(
      (await save(app, { bundle: "personal", file, revision: "x", content: "planted\n" })).status,
      400,
      file,
    );
  }
  assert.equal(await fs.readFile(path.join(app.root, "outside.md"), "utf8"), "outside\n");
  assert.equal(await fs.readFile(path.join(app.root, "personal/env/prod.env"), "utf8"), "TOKEN=synthetic\n");
  assert.equal(
    await fs.readFile(path.join(app.root, "personal/projects/x/secrets/token"), "utf8"),
    "synthetic-token\n",
  );
  assert.equal(await fs.readFile(path.join(app.root, "personal/projects/x/env/prod.env"), "utf8"), "TOKEN=nested\n");
  const folder = value(await app.call("/api/bundles/files?bundle=personal&path=projects/x/secrets"));
  assert.deepEqual(
    folder.entries.map((entry) => [entry.name, entry.protected]),
    [["token", true]],
  );
  assert.equal(
    value(await app.call("/api/bundles/files?bundle=personal&path=knowledge")).entries.find(
      (entry) => entry.name === "nested-token.md",
    ).protected,
    true,
    "a link into a protected folder is protected",
  );
  assert.equal((await read(app, { bundle: "missing", file: "knowledge/x.md" })).status, 400);
  assert.equal((await read(app, {})).status, 400);
});

test("after an asset save the index finds the new text", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  const ref = "personal//commands/check-recovery",
    marker = "zirconmarker";
  const search = async () => value(await app.call(`/api/search?q=${marker}&belief=all`)).hits.map((hit) => hit.ref);
  assert.deepEqual(await search(), []);
  const source = value(await read(app, { ref }));
  assert.equal(source.ref, ref);
  assert.equal(
    value(await save(app, { ref, revision: source.revision, content: `${source.content}\nThe ${marker} step.\n` }))
      .indexed,
    true,
  );
  assert.ok(
    (await search()).some((found) => found.endsWith("commands/check-recovery")),
    "the saved text is searchable at once",
  );
});

test("knowledge is saved like any other file", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  const source = value(await read(app, { ref: app.refs.document }));
  assert.deepEqual(source.actions.edit, { allowed: true });
  assert.equal(
    value(
      await save(app, { ref: app.refs.document, revision: source.revision, content: `${source.content}\nChecked.\n` }),
    ).indexed,
    true,
  );
  assert.match(await fs.readFile(app.documentPath, "utf8"), /Checked\./);
});

test("a bundle akm does not write to is readable, and a save into it is refused", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  const before = await fs.readFile(app.vendorPath, "utf8");
  const source = value(await read(app, { ref: app.refs.vendor }));
  assert.equal(source.actions.edit.allowed, false, "the read says Edit is not offered");
  const refused = await save(app, { ref: app.refs.vendor, revision: source.revision, content: "planted\n" });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, source.actions.edit.reason, "the save is refused with the sentence the read gave");
  assert.equal(await fs.readFile(app.vendorPath, "utf8"), before);
});

test("a file akm cannot open is refused with its cause", {
  skip: process.getuid?.() === 0 && "root reads any file",
}, async (t) => {
  const app = await launchFixture();
  const file = path.join(app.root, "personal", skillFile);
  // Hooks run in the order registered: restore the mode before the fixture is removed.
  t.after(() => fs.chmod(file, 0o644));
  t.after(() => app.stop());
  await fs.chmod(file, 0o000);
  const failed = await read(app, { bundle: "personal", file: skillFile });
  assert.equal(failed.status, 400);
  assert.match(failed.body.error, /cannot be opened: .*EACCES/);
});

test("every status comes from one mapping, and the moved routes answer only under /api/desktop", async (t) => {
  const app = await launchFixture();
  t.after(() => app.stop());
  assert.equal((await read(app, {})).status, 400, "usage");
  assert.equal((await app.call("/api/proposals/nonexistent/accept", {})).status, 404, "not found");
  const source = value(await read(app, { bundle: "personal", file: skillFile }));
  await fs.appendFile(path.join(app.root, "personal", skillFile), "#\n");
  assert.equal(
    (await save(app, { bundle: "personal", file: skillFile, revision: source.revision, content: "x" })).status,
    409,
    "conflict",
  );
  const selector = { bundle: "personal", file: "env/example.env" };
  for (const old of [
    "/api/asset/reveal",
    "/api/asset/sensitive/create",
    "/api/asset/sensitive/save",
    "/api/asset/sensitive/delete",
  ])
    assert.equal((await app.call(old, selector)).status, 404, old);
  assert.equal((await app.call(`/api/asset/sensitive?${new URLSearchParams(selector)}`)).status, 404);
  assert.equal(
    (await app.call("/api/desktop/sensitive/reveal", selector)).status,
    404,
    "the new route exists and reports the missing file",
  );
});

test("the folders akm manages are not opened by the plain editor, hidden entries shown or not", async (t) => {
  const app = await launchFixture({ git: true });
  t.after(() => app.stop());
  const listing = value(await app.call("/api/bundles/files?bundle=personal&hidden=1"));
  const git = listing.entries.find((entry) => entry.name === ".git");
  assert.equal(git.actions.read.allowed, false);
  const config = await read(app, { bundle: "personal", file: ".git/config" });
  assert.equal(config.status, 400);
  const refused = await save(app, { bundle: "personal", file: ".git/config", revision: "x", content: "[core]\n" });
  assert.equal(refused.status, 400);
  const inside = value(await app.call("/api/bundles/files?bundle=personal&path=.git&hidden=1")).entries.find(
    (entry) => entry.name === "config",
  );
  assert.equal(config.body.error, inside.actions.read.reason, "refused with the sentence akm reports for the file");
});

test("a file that is not text is listed with akm's reason for read and edit", async (t) => {
  const app = await launchFixture({
    configureFixture: async (fixture) => {
      await fs.writeFile(path.join(fixture.root, "personal/pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    },
  });
  t.after(() => app.stop());
  const entry = value(await app.call("/api/bundles/files?bundle=personal")).entries.find((e) => e.name === "pic.png");
  assert.equal(entry.actions.read.allowed, false);
  assert.equal(entry.actions.edit.allowed, false);
  const refused = await read(app, { bundle: "personal", file: "pic.png" });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, entry.actions.read.reason);
});
