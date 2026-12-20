// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { listPendingStateMigrations, upgradeHistoricalStateDatabase } from "../../../storage/state-db";
import type { MigrationStep } from "../../steps";

/** The state.db migrations this akm knows and the database has not applied, with a safety copy before one that drops schema. */
export const stateDbStep: MigrationStep = {
  id: "stateMigrations",
  inspect: () => {
    // A pending migration reads as "ready", so the preview says what apply will do.
    const pending = listPendingStateMigrations();
    return { status: pending.length > 0 ? "ready" : "current", plan: { stateMigrations: { pending } } };
  },
  apply: () => {
    const { applied, safetyCopyPath } = upgradeHistoricalStateDatabase();
    return { status: "current", plan: { stateMigrations: safetyCopyPath ? { applied, safetyCopyPath } : { applied } } };
  },
};
