// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Applies the repository settings that enforce the release process (docs/maintainers/release-checklist.md,
 * "Repository settings") through `gh api`:
 *
 *   - ruleset `main`: pull request required (merge commits only), every check a release pull request reports
 *     required with the branch up to date, no force pushes, no deletion, no bypass;
 *   - ruleset `release/*`: no force pushes;
 *   - merged branches are deleted; merge commits are allowed;
 *   - environment `release` deploys from `main` and `release/*` only;
 *   - the release branches left over from the old process are deleted.
 *
 * The required checks are read from the workflow files: every job and matrix entry .github/workflows/ci.yml runs on
 * a release pull request, plus the gate jobs of .github/workflows/release.yml (RELEASE_GATES), which run on the
 * release pull request too. The script is rerun after a matrix change, or after a job moves between workflows, and
 * the ruleset follows. Idempotent.
 * Needs `gh` logged in with admin rights on the repository.
 *
 *   bun scripts/github-settings.ts            # apply
 *   bun scripts/github-settings.ts --dry-run  # print the requests instead
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { upgradeOrigins } from "../tests/integration/upgrade-rehearsal/previous-release";

const dryRun = process.argv.includes("--dry-run");
const STALE_BRANCHES = ["release/0.9.25", "release/0.9.26", "release/0.9.27", "release/0.10.261020"];

/** The release.yml jobs that run on a release pull request; the rest build, tag or publish, or run only on a dispatch. */
export const RELEASE_GATES = [
  "integration",
  "node-smoke",
  "upgrade-origins",
  "upgrade-rehearsal",
  "desktop-tests",
  "desktop-e2e",
  "desktop-usability",
  "gated",
];

type Job = {
  name?: string;
  uses?: string;
  strategy?: { matrix?: Record<string, unknown> };
};
type Workflow = { jobs: Record<string, Job> };

/** The matrices a workflow reads from an earlier job's output (`fromJSON`), by job id: the values that job prints. */
const COMPUTED_MATRICES: Record<string, () => unknown[]> = { "upgrade-rehearsal": upgradeOrigins };

/**
 * The check names GitHub reports for a workflow's jobs: `name` or the job id, one per matrix entry. A job that calls
 * a workflow in this repository reports `<job id> / <the called job's name>`.
 */
function checkNames(workflow: Workflow, only?: string[]): string[] {
  const names: string[] = [];
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (only && !only.includes(id)) continue;
    if (job.uses) {
      if (only) names.push(...checkNames(readWorkflow(path.basename(job.uses))).map((name) => `${id} / ${name}`));
      continue;
    }
    const matrix = job.strategy?.matrix;
    if (!matrix) {
      names.push(job.name ?? id);
      continue;
    }
    // One-dimensional matrices, as this repository's are: `include` entries, or one key with a list of values.
    const [key, values] = Object.entries(matrix)[0] as [string, unknown];
    const list = Array.isArray(values) ? values : COMPUTED_MATRICES[id]?.();
    if (!list) throw new Error(`${id}: its matrix is not a list, and COMPUTED_MATRICES has no entry for it`);
    const entries: Record<string, unknown>[] = Array.isArray(matrix.include)
      ? (matrix.include as Record<string, unknown>[])
      : list.map((value) => ({ [key]: value }));
    for (const entry of entries) {
      const name = job.name
        ? job.name.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g, (_, key: string) => String(entry[key]))
        : `${id} (${Object.values(entry).join(", ")})`;
      names.push(name);
    }
  }
  return names;
}

function readWorkflow(file: string): Workflow {
  return YAML.parse(fs.readFileSync(`.github/workflows/${file}`, "utf8")) as Workflow;
}

/** Every check the ruleset on main requires. */
export function requiredChecks(): string[] {
  return [...checkNames(readWorkflow("ci.yml")), ...checkNames(readWorkflow("release.yml"), RELEASE_GATES)];
}

function api<T = unknown>(method: string, path: string, body?: unknown): T | null {
  if (dryRun && method !== "GET") {
    console.log(`${method} ${path}${body ? `\n${JSON.stringify(body, null, 2)}` : ""}`);
    return null;
  }
  const args = ["api", "-X", method, "-H", "X-GitHub-Api-Version: 2022-11-28", path];
  if (body) args.push("--input", "-");
  try {
    const out = execFileSync("gh", args, {
      encoding: "utf8",
      input: body ? JSON.stringify(body) : undefined,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return out.trim() === "" ? null : (JSON.parse(out) as T);
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    if (method === "GET" && /HTTP 404/.test(stderr)) return null;
    throw new Error(`gh api ${method} ${path} failed: ${stderr.trim()}`);
  }
}

function upsertRuleset(repo: string, ruleset: { name: string } & Record<string, unknown>): void {
  const existing = api<Array<{ id: number; name: string }>>("GET", `/repos/${repo}/rulesets`) ?? [];
  const found = existing.find((r) => r.name === ruleset.name);
  if (found) {
    api("PUT", `/repos/${repo}/rulesets/${found.id}`, ruleset);
    console.log(`ruleset ${ruleset.name}: updated`);
  } else {
    api("POST", `/repos/${repo}/rulesets`, ruleset);
    console.log(`ruleset ${ruleset.name}: created`);
  }
}

/** The `main` ruleset: every field GitHub keeps on it, so an update resets none (a field left out is set to its default). */
export function mainRuleset(checks: string[]): { name: string } & Record<string, unknown> {
  return {
    name: "main",
    target: "branch",
    enforcement: "active",
    bypass_actors: [],
    conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          require_extra_approval_for_unattributed_changes: true,
          required_review_thread_resolution: false,
          allowed_merge_methods: ["merge"],
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: false,
          required_status_checks: checks.map((context) => ({ context })),
        },
      },
    ],
  };
}

function main(): void {
  const remote = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const repo = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)?.[1];
  if (!repo) throw new Error(`origin is not a GitHub repository: ${remote}`);
  const checks = requiredChecks();
  console.log(`${repo}: ${checks.length} required checks on main:\n  ${checks.join("\n  ")}`);

  upsertRuleset(repo, mainRuleset(checks));

  upsertRuleset(repo, {
    name: "release branches",
    target: "branch",
    enforcement: "active",
    bypass_actors: [],
    conditions: { ref_name: { include: ["refs/heads/release/*"], exclude: [] } },
    rules: [{ type: "non_fast_forward" }],
  });

  api("PATCH", `/repos/${repo}`, { delete_branch_on_merge: true, allow_merge_commit: true });
  console.log("repository: merged branches are deleted; merge commits allowed");

  // The environment keeps its reviewers and wait timer; only the deployment branches change.
  type Environment = {
    protection_rules?: Array<{
      type: string;
      wait_timer?: number;
      prevent_self_review?: boolean;
      reviewers?: Array<{ type: string; reviewer: { id: number } }>;
    }>;
  };
  const environment = api<Environment>("GET", `/repos/${repo}/environments/release`);
  const rules = environment?.protection_rules ?? [];
  const reviewerRule = rules.find((rule) => rule.type === "required_reviewers");
  api("PUT", `/repos/${repo}/environments/release`, {
    wait_timer: rules.find((rule) => rule.type === "wait_timer")?.wait_timer ?? 0,
    prevent_self_review: reviewerRule?.prevent_self_review ?? false,
    reviewers: (reviewerRule?.reviewers ?? []).map((r) => ({ type: r.type, id: r.reviewer.id })),
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  });
  const policies =
    api<{ branch_policies: Array<{ name: string }> }>(
      "GET",
      `/repos/${repo}/environments/release/deployment-branch-policies`,
    )?.branch_policies.map((policy) => policy.name) ?? [];
  for (const name of ["main", "release/*"]) {
    if (!policies.includes(name)) {
      api("POST", `/repos/${repo}/environments/release/deployment-branch-policies`, { name, type: "branch" });
    }
  }
  console.log("environment release: deploys from main and release/* only");

  for (const branch of STALE_BRANCHES) {
    if (api("GET", `/repos/${repo}/branches/${encodeURIComponent(branch)}`)) {
      api("DELETE", `/repos/${repo}/git/refs/heads/${branch}`);
      console.log(`deleted ${branch}`);
    }
  }
}

if (import.meta.main) main();
