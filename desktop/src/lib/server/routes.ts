// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createRequire } from "node:module";
import os from "node:os";
import {
  activity,
  assets,
  backups,
  bundles,
  config,
  documents,
  feedback,
  plugins,
  proposals,
  sensitive,
  setup,
  UsageError,
} from "akm-cli/workspace";
import { USAGE_PAGES } from "../page-names.js";
import { copyEntry, deleteEntry, makeFolder, moveEntry, revealEntry } from "./features/file-operations.js";
import { readDocument, readFile, saveFile } from "./features/files.js";
import { healthChecks } from "./features/health.js";
import { preferencesView, savePreferences, tryApply, validTheme, validUpdateChannel } from "./features/preferences.js";
import { reveal } from "./features/reveal.js";
import { desktopApp, followUpdateChannel, hostTools } from "./features/software.js";
import { count, fields, flag, HttpFailure, text } from "./input.js";

const require = createRequire(import.meta.url);
const akmPackage = require("akm-cli/package.json") as { version: string };

type Params = Record<string, string>;
/**
 * Every route Desktop serves, in one table. A route names its operation and turns the request into that operation's
 * input; transport (auth, limits, envelope, scrubbing, error status) is `http.ts`'s. A request field the operation does
 * not know is ignored; what a field means is the operation's to decide. Everything Desktop itself owns is under
 * /api/desktop/*; every other path is akm's.
 */
export type Route =
  | {
      method: "GET";
      name: string;
      path: RegExp;
      url: string;
      literal?: boolean;
      run: (query: URLSearchParams, params: Params) => unknown;
    }
  | {
      method: "POST";
      name: string;
      path: RegExp;
      url: string;
      limit?: "document";
      background?: boolean;
      literal?: boolean;
      run: (body: unknown, params: Params) => unknown;
    };

const exact = (path: string) => new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const pattern = (path: string) => new RegExp(`^${path.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);
/** A route's name in the usage counts: its path as this table writes it, without `/api/` (`proposals/:id/accept`). */
const nameOf = (path: string) => path.replace(/^\/api\//, "");
const get = <Path extends string, Result>(
  path: Path,
  run: (query: URLSearchParams, params: Params) => Result,
  literal = false,
) => ({
  method: "GET" as const,
  url: path,
  name: nameOf(path),
  path: path.includes(":") ? pattern(path) : exact(path),
  run,
  literal,
});
const post = <Path extends string, Result>(
  path: Path,
  run: (body: unknown, params: Params) => Result,
  options: { limit?: "document"; literal?: boolean; background?: boolean } = {},
) => ({
  method: "POST" as const,
  url: path,
  name: nameOf(path),
  path: path.includes(":") ? pattern(path) : exact(path),
  run,
  ...options,
});

/** Where the app reports a page it opened; its own calls are not counted as API calls. */
export const USAGE_PAGE_ROUTE = "/api/desktop/usage/page";

const refOf = (query: URLSearchParams) => ({ ref: text(query, "ref").trim() });
type Input<T> = T extends (input: infer I) => unknown ? I : never;
/** A route that passes the known fields of its body straight to an operation. */
const body =
  <T extends (input: never) => unknown>(operation: T, keys: readonly string[], where: string) =>
  (value: unknown) =>
    operation(fields<Input<T>>(value, keys, where) as never) as ReturnType<T>;

/**
 * A change to the config, with the config it left. A page that had to read it again could fail to, and then show what
 * was saved as not saved.
 */
const withConfig =
  <Input, Result extends object>(write: (input: Input) => Result) =>
  (input: Input) => ({ ...write(input), config: config.get() });

/** Likewise with the bundles it left, as the shell lists them. */
const saveBundleSettings = async (input: Parameters<typeof bundles.setSettings>[0]) => ({
  ...bundles.setSettings(input),
  bundles: await bundles.list({ git: false }),
});

const renameBundle = async (input: Parameters<typeof bundles.rename>[0]) => ({
  ...(await bundles.rename(input)),
  bundles: input.dryRun ? null : await bundles.list({ git: false }),
});

/** A typed fix travels as two parallel lists; the operation takes pairs. */
function fix(value: { replace?: unknown; with?: unknown }) {
  const { replace, with: replacement } = value;
  if (replace === undefined && replacement === undefined) return undefined;
  const strings = (item: unknown): item is string[] =>
    Array.isArray(item) && item.every((entry) => typeof entry === "string");
  if (!strings(replace) || !strings(replacement) || !replace.length || replace.length !== replacement.length)
    throw new HttpFailure(400, "INVALID_FLAG_VALUE", "replace and with must be lists of the same length.");
  return replace.map((old, index) => ({ replace: old, with: replacement[index] as string }));
}

const sensitiveKeys = ["ref", "bundle", "file", "content", "revision"] as const;
const sensitiveBody = <T>(value: unknown, where: string) => fields<T>(value, sensitiveKeys, where);

/** Starts a software operation. The checks look at the installed programs, so they are out of date once it ends. */
function startSoftware(...operation: Parameters<typeof hostTools.start>) {
  const started = hostTools.start(...operation);
  void hostTools.pending?.then(() => healthChecks.outdated(true));
  return started;
}

export const routes = [
  // Desktop's own.
  get("/api/desktop", () => ({
    hostname: os.hostname(),
    native: process.env.AKM_DESKTOP_NATIVE === "1",
    version: process.env.AKM_DESKTOP_VERSION ?? "development",
    akmVersion: akmPackage.version,
    commit: process.env.AKM_DESKTOP_COMMIT,
  })),
  get("/api/desktop/preferences", () => preferencesView()),
  // A page opened, counted by its name in the usage counts; a name that is not one of Desktop's pages is not counted.
  post(
    USAGE_PAGE_ROUTE,
    (value) => {
      const { page } = fields<{ page?: unknown }>(value, ["page"], "usage page");
      if (typeof page === "string" && USAGE_PAGES.has(page)) activity.recordUse(`page ${page}`);
      return {};
    },
    { background: true },
  ),
  post("/api/desktop/preferences", async (value) => {
    const { theme, updateChannel } = fields<{
      theme?: unknown;
      updateChannel?: unknown;
    }>(value, ["theme", "updateChannel"], "preferences");
    if (theme !== undefined && !validTheme(theme))
      throw new HttpFailure(400, "INVALID_PREFERENCE", "Choose the system, light or dark appearance.");
    if (updateChannel !== undefined && !validUpdateChannel(updateChannel))
      throw new HttpFailure(400, "INVALID_PREFERENCE", "Choose the stable or the prerelease channel for AKM Desktop.");
    const saved = await savePreferences({
      ...(validTheme(theme) ? { theme } : {}),
      ...(validUpdateChannel(updateChannel) ? { updateChannel } : {}),
    });
    // The choice is saved either way; `applied` says whether the running updater has it yet.
    const applied: { applied?: boolean; applyError?: string } =
      updateChannel === undefined ? {} : await tryApply(() => followUpdateChannel(saved.updateChannel));
    return { ...saved, ...applied };
  }),
  get("/api/desktop/software", async () => {
    const host = hostTools.snapshot();
    return {
      host,
      desktop: await desktopApp(),
      engine: akmPackage.version,
      // The one release channel of akm and its plugins: the one akm has recorded, else the one the installed akm came
      // from, else (no akm yet, so setup installs this app's own release) the one this app's akm came from.
      channel: plugins.followedChannel(host.cli?.version ?? akmPackage.version),
      hostVersion: activity.hostVersion({ ...host.upgrade, installed: host.cli?.version }),
      preferences: await preferencesView(),
    };
  }),
  post("/api/desktop/software", async (value) => {
    const request = fields<{ action?: unknown; harness?: unknown; consent?: unknown; channel?: unknown }>(
      value,
      ["action", "harness", "consent", "channel"],
      "software action",
    );
    if (
      typeof request.action !== "string" ||
      (request.harness !== undefined && typeof request.harness !== "string") ||
      (request.consent !== undefined && typeof request.consent !== "boolean") ||
      (request.channel !== undefined && request.channel !== "latest" && request.channel !== "next")
    )
      throw new HttpFailure(400, "INVALID_SOFTWARE_ACTION", "AKM Desktop cannot install or update that.");
    try {
      // A host upgrade past Desktop's engine would leave Desktop unable to read an index the host migrated; HostTools
      // asks akm for the release it would install, right before it upgrades, and applies the same policy as the preview.
      return request.action === "desktop-menu-install"
        ? await desktopApp("menu-install")
        : request.action === "desktop-update-check"
          ? await desktopApp("update-check")
          : startSoftware(
              request.action,
              request.harness as string | undefined,
              // A release channel the person just chose for akm and its plugins; akm records it.
              request.channel as "latest" | "next" | undefined,
              {
                consent: request.consent === true,
                checkUpgrade: (plan) => activity.hostVersion(plan).upgrade,
              },
            );
    } catch (error) {
      throw new HttpFailure(
        400,
        "SOFTWARE_ACTION_FAILED",
        error instanceof Error ? error.message : "The installation or update did not finish.",
      );
    }
  }),
  post("/api/desktop/pick-folder", async (value) => {
    const { start } = fields<{ start?: unknown }>(value, ["start"], "folder dialog");
    if (start !== undefined && typeof start !== "string")
      throw new HttpFailure(400, "INVALID_FOLDER_DIALOG", "The folder to start in must be a path.");
    try {
      const path = await desktopApp("pick-folder", start === undefined ? {} : { start });
      return { path: typeof path === "string" ? path : null };
    } catch (error) {
      throw new HttpFailure(
        400,
        "FOLDER_DIALOG_FAILED",
        error instanceof Error ? error.message : "The folder dialog did not open.",
      );
    }
  }),
  get("/api/desktop/document", (query) => readDocument(Object.fromEntries(query)), true),
  get("/api/desktop/file", (query) => readFile(Object.fromEntries(query)), true),
  post("/api/desktop/file/save", (value) => saveFile(value), { limit: "document" }),
  post("/api/desktop/files/move", (value) => moveEntry(value)),
  post("/api/desktop/files/copy", (value) => copyEntry(value)),
  post("/api/desktop/files/reveal", async (value) => {
    try {
      return await revealEntry(value);
    } catch (error) {
      throw error instanceof UsageError
        ? error
        : new HttpFailure(
            400,
            "REVEAL_FAILED",
            error instanceof Error ? error.message : "The file could not be shown.",
          );
    }
  }),
  post("/api/desktop/files/folder", (value) => makeFolder(value)),
  post("/api/desktop/files/delete", (value) => deleteEntry(value)),
  get("/api/desktop/sensitive", (query) => sensitive.describe(Object.fromEntries(query))),
  post("/api/desktop/sensitive/reveal", (value) => reveal(value), { literal: true, background: true }),
  post(
    "/api/desktop/sensitive/create",
    (value) => {
      const { revision: _ignored, ...input } = sensitiveBody<Input<typeof sensitive.save>>(value, "sensitive create");
      return sensitive.save(input);
    },
    { limit: "document" },
  ),
  post(
    "/api/desktop/sensitive/save",
    (value) => sensitive.save(sensitiveBody<Input<typeof sensitive.save>>(value, "sensitive save")),
    { limit: "document" },
  ),
  post(
    "/api/desktop/sensitive/delete",
    (value) => sensitive.remove(sensitiveBody<Input<typeof sensitive.remove>>(value, "sensitive delete")),
    { limit: "document" },
  ),

  // Reads.
  get("/api/overview/pulse", () => activity.pulse()),
  get("/api/health", () => healthChecks.report()),
  get("/api/health/last", () => healthChecks.last()),
  // "Check again": the next report is of a new run.
  post(
    "/api/health/check",
    () => {
      healthChecks.outdated(true);
      return {};
    },
    { background: true },
  ),
  get("/api/retrieval", (query) => activity.retrievalTrend({ since: text(query, "since") })),
  get("/api/improve/impact", (query) => activity.improveImpact({ since: text(query, "since") })),
  get("/api/tasks/history", (query) =>
    activity.taskHistory({
      taskId: text(query, "taskId"),
      since: text(query, "since"),
      until: text(query, "until"),
      limit: count(query, "limit"),
    }),
  ),
  get("/api/tasks/log", (query) =>
    activity.taskRunLog({ taskId: text(query, "taskId"), startedAt: text(query, "startedAt") }),
  ),
  get("/api/meta", () => activity.meta()),
  get("/api/tasks/runs", (query) => activity.taskRuns({ since: text(query, "since") })),
  get("/api/improve/runs", (query) => activity.improveRuns({ since: text(query, "since") })),
  get("/api/improve/run", (query) => activity.improveRun({ id: text(query, "id") })),
  get("/api/workflows/runs", (query) => activity.workflowRuns({ since: text(query, "since") })),
  get("/api/workflows/run", (query) => activity.workflowRun({ id: text(query, "id") })),
  get("/api/events", (query) => activity.events({ since: text(query, "since"), until: text(query, "until") })),
  get("/api/graph", (query) => assets.graph({ links: query.get("links") !== "false" })),
  get("/api/search", async (query) => {
    // How long the search took is another number each time: without it, an answer that finds the same is the same.
    const { timing: _, ...found } = await assets.search({
      q: text(query, "q"),
      type: query.get("type") || undefined,
      bundle: query.get("bundle") || undefined,
      belief: query.get("belief") || undefined,
      project: query.get("project") || undefined,
      scope: Object.fromEntries(["user", "agent", "run", "channel"].map((key) => [key, text(query, `scope_${key}`)])),
      limit: count(query, "limit"),
    });
    return found;
  }),
  get("/api/rules/choices", (query) => assets.ruleChoices({ project: text(query, "project") })),
  get("/api/projects/overview", (query) => assets.projectOverview({ project: text(query, "project") })),
  get("/api/search/misses", (query) => assets.searchMisses({ since: text(query, "since") })),
  get("/api/asset", (query) => assets.show(refOf(query))),
  get("/api/asset/history", (query) =>
    assets.history({ ...refOf(query), revision: query.get("revision") ?? undefined, limit: count(query, "limit") }),
  ),
  get("/api/asset/links", (query) => assets.links(refOf(query))),
  get("/api/asset/related", (query) =>
    assets.related({ ...refOf(query), scope: (text(query, "scope") as "all" | "bundle") || "all" }),
  ),
  get("/api/asset/improve", (query) => assets.improvement(refOf(query))),
  get("/api/asset/source", (query) => documents.readSource({ ref: text(query, "ref") })),
  get("/api/bundles", (query) => bundles.list({ git: query.get("git") !== "false" })),
  get("/api/bundles/status", (query) => bundles.status({ bundle: text(query, "bundle") })),
  get("/api/assets/moved-links", () => assets.movedLinks()),
  get("/api/bundles/files", (query) =>
    assets.bundleFiles({ bundle: text(query, "bundle"), path: text(query, "path"), hidden: flag(query, "hidden") }),
  ),
  get("/api/config", () => config.get()),
  get("/api/config/settings", () => config.settings()),
  get("/api/setup/detect", () => setup.detect()),
  get("/api/proposals", (query) =>
    proposals.list({
      status: text(query, "status"),
      source: text(query, "source"),
      age: text(query, "age"),
      week: text(query, "week"),
      class: text(query, "class"),
      limit: count(query, "limit"),
    }),
  ),
  get("/api/proposals/:id", (_query, params) => proposals.get({ id: params.id! })),
  get("/api/changes", (query) =>
    proposals.recentChanges({ bundle: text(query, "bundle"), limit: count(query, "limit") }),
  ),

  // Writes.
  post("/api/feedback", (value) => {
    const input = fields<{
      ref: string;
      signal: "positive" | "negative";
      reason?: string;
      tags?: string[];
      source?: string;
      replace?: unknown;
      with?: unknown;
    }>(value, ["ref", "signal", "reason", "tags", "source", "replace", "with"], "feedback");
    const { replace: _replace, with: _with, ...rest } = input;
    return feedback.record({ ...rest, fix: fix(input) });
  }),
  post("/api/bundles/add", body(bundles.add, ["source", "name", "writable"], "bundle add")),
  post("/api/backups/prune", body(backups.prune, ["olderThan", "dryRun", "confirm"], "backups prune")),
  post("/api/bundles/index", () => bundles.index()),
  post("/api/bundles/remove", body(bundles.remove, ["bundle", "confirm"], "bundle remove")),
  post("/api/bundles/update", body(bundles.update, ["bundle"], "bundle update")),
  post("/api/bundles/rename", body(renameBundle, ["bundle", "name", "dryRun"], "bundle rename")),
  post("/api/bundles/settings", body(saveBundleSettings, ["bundle", "enabled", "writable"], "bundle settings")),
  post("/api/setup/apply", body(setup.apply, ["dir", "harness", "connection", "learning"], "setup apply")),
  post("/api/config/set", body(withConfig(config.change), ["set", "unset"], "config")),
  post("/api/config/projects", body(withConfig(config.changeProjects), ["set", "unset"], "projects")),
  post(
    "/api/config/embedding",
    body(withConfig(config.saveEmbedding), ["kind", "model", "endpoint", "key"], "embedding"),
  ),
  post("/api/config/connections/save", body(withConfig(config.saveConnection), ["name", "entry"], "connection save")),
  post("/api/config/connections/remove", body(withConfig(config.removeConnection), ["name"], "connection remove")),
  post(
    "/api/documents/create-file",
    body(documents.createFile, ["bundle", "folder", "type", "name", "title", "content"], "file create"),
    {
      limit: "document",
    },
  ),
  post("/api/documents/check", body(documents.check, ["bundle", "path", "content"], "document check"), {
    limit: "document",
    background: true,
  }),
  post("/api/documents/frontmatter", body(documents.frontmatter, ["bundle", "path", "content"], "frontmatter"), {
    limit: "document",
    background: true,
  }),
  post(
    "/api/documents/apply-frontmatter",
    body(documents.applyFrontmatter, ["content", "changes"], "frontmatter change"),
    {
      limit: "document",
      background: true,
    },
  ),
  post("/api/bundles/commit", body(bundles.commit, ["bundle", "message", "push"], "bundle commit")),
  post("/api/bundles/push", body(bundles.push, ["bundle"], "bundle push")),
  post("/api/assets/update-moved-links", body(assets.updateMovedLinks, ["bundle"], "moved links")),
  post("/api/asset/save", body(documents.save, ["ref", "content", "revision"], "document save"), { limit: "document" }),
  post("/api/asset/retire", body(documents.retire, ["ref", "revision"], "document retire")),
  post("/api/proposals/accept", body(proposals.acceptMany, ["ids"], "accept")),
  post("/api/proposals/reject", body(proposals.rejectMany, ["ids", "reason"], "reject")),
  post("/api/proposals/:id/accept", (_value, params) => proposals.accept({ id: params.id! })),
  post("/api/proposals/:id/reject", (value, params) =>
    proposals.reject({ id: params.id!, reason: fields<{ reason: string }>(value ?? {}, ["reason"], "reject").reason }),
  ),
  post("/api/proposals/:id/revert", (_value, params) => proposals.revert({ id: params.id! })),
  post("/api/proposals/:id/reopen", (_value, params) => proposals.reopen({ id: params.id! })),
] as const satisfies readonly Route[];
