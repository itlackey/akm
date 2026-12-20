// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { parsePlacementRef } from "../core/asset/resolve-ref";
import { legacyProposalRefType } from "./legacy-records";
import type { Proposal } from "./proposal-types";

function isSensitiveRef(ref: string): boolean {
  try {
    const type = legacyProposalRefType(ref) ?? parsePlacementRef(ref).type;
    return type === "env" || type === "secret";
  } catch {
    return false;
  }
}

export function proposalContainsSensitiveContent(proposal: Proposal): boolean {
  return isSensitiveRef(proposal.ref) || proposal.changes.some((change) => isSensitiveRef(change.ref));
}
