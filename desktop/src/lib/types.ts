// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SensitiveWriteResult } from "akm-cli/workspace";
import type { GetResult, PostResult, StateResult } from "./client";

export type { SensitiveWriteResult };
export type Retirement = PostResult<"/asset/retire">;
export type SensitiveInfo = GetResult<"/desktop/sensitive">;
export type SensitiveValue = PostResult<"/desktop/sensitive/reveal">;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };
export type Asset = NonNullable<GetResult<"/asset">["asset"]>;
export type Bundle = GetResult<"/bundles">["bundles"][number];
export type Source = GetResult<"/desktop/file">;
export type History = GetResult<"/asset/history">;
export type ProposalDetail = GetResult<`/proposals/${string}`>;
export type ProposalQueue = StateResult<"/proposals">;
export type Proposal = ProposalQueue["proposals"][number];
export type FrontmatterRead = PostResult<"/documents/frontmatter">;
/** A frontmatter key set to a value, or removed. */
export type PropertyChange = { key: string; value?: Json; remove?: true };
export type TextCheck = PostResult<"/documents/check">;
