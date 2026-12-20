// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { GetResult, StateResult } from "./client";

export type ActivityHealth = GetResult<"/health">;
export type ActivityCheck = ActivityHealth["hardChecks"][number];
export type ActivityOverview = GetResult<"/overview">;
type Metrics = NonNullable<ActivityOverview["metrics"]>;
export type ModelCount = Metrics["llm"]["byProcess"][string];
export type ActivityRun = GetResult<"/improve/run">;
export type ActivityRunUsage = ActivityRun["usage"][number];
export type ActivityRetrieval = StateResult<"/retrieval">;
export type ActivityImpact = GetResult<"/improve/impact">;
export type ActivityPulse = StateResult<"/overview/pulse">;
export type ActivityTaskHistory = GetResult<"/tasks/history">;
export type ActivityTaskLog = GetResult<"/tasks/log">;
export type ActivityTaskRun = StateResult<"/tasks/runs">["runs"][number];
export type ActivityWorkflowRun = StateResult<"/workflows/runs">["runs"][number];
export type WorkflowTrace = GetResult<"/workflows/run">;
