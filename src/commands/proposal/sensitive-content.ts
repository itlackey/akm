// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { isValueBearingType } from "../../core/asset/asset-placement";
import { parseBundleRef } from "../../core/asset/asset-ref";
import { isProtectedPlace, protectedTypeOf } from "../../core/assets/files";
import { legacyProposalRefType } from "../../proposals/legacy-records";
import type { Proposal } from "../../proposals/proposal-types";

function isSensitiveRef(ref: string): boolean {
  try {
    const { conceptId } = parseBundleRef(ref);
    const legacyType = legacyProposalRefType(ref);
    return (
      isValueBearingType(legacyType) ||
      protectedTypeOf(conceptId) !== undefined ||
      isProtectedPlace(path.posix.dirname(conceptId))
    );
  } catch {
    return true;
  }
}

export function proposalContainsSensitiveContent(proposal: Proposal): boolean {
  return isSensitiveRef(proposal.ref) || proposal.changes.some((change) => isSensitiveRef(change.ref));
}
