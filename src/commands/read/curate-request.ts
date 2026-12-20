// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { loadConfig } from "../../core/config/config";
import { UsageError } from "../../core/errors";
import { parsePositiveIntFlag } from "../../core/parse-positive-int";
import { resolveProject } from "../../core/projects";
import { resolveUsageEventSource, type UsageEventSource } from "../../indexer/usage/usage-events";
import type { OutputMode } from "../../output/context";
import { akmCurate, type CurateResponse } from "./curate";
import {
  parseBeliefFilterMode,
  parseIncludeFlags,
  parseScopeFilterFlags,
  projectContext,
  withProjectDefaults,
} from "./search";

/**
 * Validate the curate arguments and run the curation. The one path both
 * `akm curate` and the in-process `curate()` of `src/api.ts` go through, so
 * argument errors and ranking cannot drift between them. Takes the output
 * mode explicitly (it only picks the attribution projection) instead of
 * reading the process-level singleton.
 */
export async function runCurate(
  args: {
    query?: string;
    type?: string;
    limit?: string;
    from?: string | string[];
    filters?: string[];
    include?: string[];
    prefer?: string[];
    belief?: string;
    /** In-process callers (an agent's tool) name the run's source; the CLI reads `AKM_EVENT_SOURCE`. */
    eventSource?: UsageEventSource;
    /** The project to use (`--project`); absent: the one `cwd` selects. */
    project?: string;
    /** The working directory that selects a project; default: the process's. */
    cwd?: string;
  },
  outputMode: Pick<OutputMode, "detail" | "shape">,
): Promise<CurateResponse> {
  if (!args.query || !String(args.query).trim()) {
    throw new UsageError(
      'A curate query is required. Usage: akm curate "<task or prompt>" [--type <type>] [--limit <n>]',
      "MISSING_REQUIRED_ARGUMENT",
      'Describe the task you want assets for, e.g. `akm curate "deploy to prod"`.',
    );
  }
  const limitParsed = parsePositiveIntFlag(args.limit ?? undefined);
  const project = resolveProject(loadConfig(), { project: args.project, cwd: args.cwd });
  const { source, projectSources, filters, prefer, include, view } = withProjectDefaults(project, {
    source: args.from,
    include: parseIncludeFlags(args.include),
    filters: parseScopeFilterFlags(args.filters ?? [], "--filter"),
    prefer: parseScopeFilterFlags(args.prefer ?? [], "--prefer"),
  });
  const curated = await akmCurate({
    query: args.query,
    type: args.type,
    limit: limitParsed && limitParsed > 0 ? limitParsed : 4,
    source,
    projectSources,
    filters,
    prefer,
    include,
    belief: parseBeliefFilterMode(args.belief ?? "current"),
    eventSource: args.eventSource ?? resolveUsageEventSource(),
    attributionProjection: outputMode.shape === "agent" || outputMode.detail === "brief" ? "agent" : outputMode.detail,
    project: projectContext(project, filters),
  });
  return view ? { ...curated, project: view } : curated;
}
