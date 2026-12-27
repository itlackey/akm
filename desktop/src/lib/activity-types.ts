// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult, StateResult } from "./client";

export type ActivityHealth = GetResult<"/health">;
export type ActivityCheck = ActivityHealth["hardChecks"][number];
export type ActivityOverview = GetResult<"/overview">;
export type ActivityPulse = StateResult<"/overview/pulse">;
export type ActivityImpact = Extract<GetResult<"/improve/impact">, { available: true }>;
export type ActivityTaskRun = StateResult<"/tasks/runs">["runs"][number];
export type ActivityWorkflowRun = StateResult<"/workflows/runs">["runs"][number];
export type ActivityImproveRun = StateResult<"/improve/runs">["runs"][number];
/** One run in full, of each kind. */
export type TaskRun = StateResult<"/tasks/history">["runs"][number];
export type WorkflowTrace = GetResult<"/workflows/run">;
export type ImproveRun = GetResult<"/improve/run">;
