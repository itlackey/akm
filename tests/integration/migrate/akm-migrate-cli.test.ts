// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { main } from "../../../scripts/akm-migrate";

// `scripts/akm-migrate.ts` is no command of its own: it is the entry the `akm upgrade` of an older release spawns
// (`dist/scripts/akm-migrate.js apply`) after it installs.
describe("the migrator entry older upgrades spawn", () => {
  test("the surface is `status` and `apply`, nothing else", async () => {
    await expect(main([])).rejects.toThrow(/Choose `status \[<file>...\]` or `apply \[<file>...\]`/);
    await expect(main(["--help"])).rejects.toThrow(/Choose `status \[<file>...\]` or `apply/);
    // The per-generation verbs are gone: one tool, one plan.
    await expect(main(["task-v4-apply"])).rejects.toThrow(/Choose `status \[<file>...\]` or `apply/);
    await expect(main(["status", "--dry-run"])).rejects.toThrow(/`status` does not accept --dry-run/);
    await expect(main(["apply", "--dry-run"])).rejects.toThrow(/`apply` does not accept --dry-run/);
    await expect(main(["apply", "--force"])).rejects.toThrow(/`apply` does not accept --force/);
  });
});
