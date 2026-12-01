// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import {
  applyProposalRecordsMigration,
  inspectProposalRecordsMigration,
  type ProposalRecordsMigrationStatus,
} from "./proposal-records-migrate";

function result(status: ProposalRecordsMigrationStatus): StepResult {
  return { status: status.status, plan: { proposalRecords: status.proposalRecords } };
}

export const proposalRecordsStep: MigrationStep = {
  id: "proposalRecords",
  inspect: () => result(inspectProposalRecordsMigration()),
  apply: () => result(applyProposalRecordsMigration()),
};
