// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { toErrorMessage } from "../../core/common";
import type { AkmConfig } from "../../core/config/config";
import { learningStatus } from "../../setup/learning";
import { resolveImproveStrategy, resolveProcessEnabled } from "../improve/improve-strategies";
import { resolveProposalQueueTarget } from "../proposal/repository";

/** Who owns the primary stash's proposal queue, and whether the active strategy extracts. */
export interface ProposalQueueState {
  stashDir: string;
  /** Background learning is on (`improve.enabled`). */
  learningOn: boolean;
  /** The configured improve strategy's name, as the resolver reports it; absent when it did not resolve. */
  strategy?: string;
  /** The resolver's refusal of the configured strategy (a removed or unknown one); absent when it resolved. */
  strategyError?: string;
  /** The configured improve strategy enables the extract process. */
  extractEnabled: boolean;
  /** The resolver's refusal; absent when the queue has a writable owner. */
  problem?: string;
}

/**
 * Resolve the proposal queue owner through the resolver extract and every other
 * proposal writer use. A strategy that does not resolve carries the resolver's error: extraction is then not known to
 * be on or off.
 */
export function proposalQueueState(config: AkmConfig, stashDir: string): ProposalQueueState {
  let extractEnabled = false;
  let strategy: { strategy: string } | { strategyError: string };
  try {
    const selected = resolveImproveStrategy(undefined, config);
    extractEnabled = resolveProcessEnabled("extract", selected.config);
    strategy = { strategy: selected.name };
  } catch (error) {
    strategy = { strategyError: toErrorMessage(error) };
  }
  const base = { stashDir, learningOn: learningStatus(config).on, ...strategy, extractEnabled };
  try {
    resolveProposalQueueTarget(stashDir, config);
    return base;
  } catch (error) {
    return { ...base, problem: toErrorMessage(error) };
  }
}
