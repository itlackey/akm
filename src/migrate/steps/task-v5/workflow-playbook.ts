// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { ensureAkmMarkdownType } from "../../../core/asset/akm-markdown";
import { parseFrontmatterBlock } from "../../../core/asset/frontmatter";
import { WORKFLOW_KEYS } from "../../../workflows/parser";
import { contained, type FileReplacement, moveFileWithBackup, type TaskFileRoot } from "../../files";
import { type WorkflowToV5Blocked, type WorkflowToV5Input, workflowBlocked } from "./workflow-to-v5";

export interface WorkflowPlaybookMove extends FileReplacement {
  readonly status: "converted";
  readonly reason: "playbook-converted";
  readonly targetPath: string;
  readonly rootPath: string;
  readonly notes: readonly string[];
}

/** Only well-formed, nonempty prose with no workflow program keys is eligible for a move. */
function isPlaybook(text: string): boolean {
  const block = parseFrontmatterBlock(text);
  if (!block) return !/^---[ \t]*(?:\r?\n|$)/.test(text.trimStart()) && text.trim() !== "";
  if (block.content.trim() === "") return false;
  try {
    const data: unknown = block.frontmatter.trim() ? parseYaml(block.frontmatter) : {};
    return (
      data !== null &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      !WORKFLOW_KEYS.some((key) => Object.hasOwn(data, key))
    );
  } catch {
    return false;
  }
}

/** A destination's existing ancestors must be real directories under the bundle root. */
function commandDirectoriesAreSafe(directory: string, root: string): boolean {
  if (directory === root) {
    return fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory() === true && fs.realpathSync(root) === root;
  }
  if (!commandDirectoriesAreSafe(path.dirname(directory), root)) return false;
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  return stat === undefined || stat.isDirectory();
}

/** A prose playbook becomes a command at the same relative path in its own bundle. */
export function planWorkflowPlaybook(
  input: WorkflowToV5Input,
  root: TaskFileRoot,
  namedFile: string,
): WorkflowPlaybookMove | WorkflowToV5Blocked | undefined {
  const { filePath, bytes, name } = input;
  const text = bytes.toString("utf8");
  if (path.basename(filePath).toLowerCase() === "readme.md" || !isPlaybook(text)) return undefined;

  const command = `commands/${name}.md`;
  const rootPath = fs.realpathSync(root.root);
  const targetPath = path.join(rootPath, command);
  const rerun = `Then run \`akm migrate apply workflows/${name}.md\` again.`;
  if (!input.writable) {
    return workflowBlocked(
      filePath,
      "read-only-source",
      "the owning source is not writable",
      `Make the bundle writable. ${rerun}`,
    );
  }
  const parent = path.dirname(filePath);
  if (
    fs.lstatSync(namedFile).isSymbolicLink() ||
    !contained(fs.realpathSync(root.bundleRoot ?? root.root), rootPath) ||
    filePath !== path.join(rootPath, "workflows", `${name}.md`)
  ) {
    return workflowBlocked(
      filePath,
      "unsafe-playbook-path",
      "the named playbook must be a regular file inside its workflow directory",
      `Name the original playbook in the bundle's real workflows directory. ${rerun}`,
    );
  }
  if (!Buffer.from(text).equals(bytes)) {
    return workflowBlocked(
      filePath,
      "invalid-playbook-encoding",
      "the playbook is not valid UTF-8",
      `Save the playbook as UTF-8. ${rerun}`,
    );
  }
  if ((fs.statSync(parent).mode & 0o222) === 0) {
    return workflowBlocked(
      filePath,
      "read-only-source",
      `${parent} is not writable`,
      `Make the directory writable. ${rerun}`,
    );
  }
  if (!commandDirectoriesAreSafe(path.dirname(targetPath), rootPath)) {
    return workflowBlocked(
      filePath,
      "unsafe-command-path",
      `${targetPath} must be inside real directories`,
      `Use real directories for the command destination. ${rerun}`,
    );
  }
  if (fs.lstatSync(targetPath, { throwIfNoEntry: false })) {
    return workflowBlocked(
      filePath,
      "command-file-exists",
      `${targetPath} already exists and is never overwritten`,
      `Rename the existing command or resolve the move by hand. ${rerun}`,
    );
  }
  return {
    status: "converted",
    reason: "playbook-converted",
    filePath,
    targetPath,
    rootPath,
    mode: input.mode,
    before: bytes,
    after: Buffer.from(ensureAkmMarkdownType(text, "command"), "utf8"),
    notes: input.namedBy.length
      ? [
          `Task files that name workflows/${name}: ${input.namedBy.join(", ")}. Review these references for commands/${name}.`,
        ]
      : [],
  };
}

export function applyWorkflowPlaybooks(
  playbooks: readonly WorkflowPlaybookMove[],
  backupPath: string,
): { moved: WorkflowPlaybookMove[]; conflicts: string[] } {
  const moved: WorkflowPlaybookMove[] = [];
  const conflicts: string[] = [];
  for (const playbook of playbooks) {
    if (!commandDirectoriesAreSafe(path.dirname(playbook.targetPath), playbook.rootPath)) {
      conflicts.push(playbook.targetPath);
      continue;
    }
    const result = moveFileWithBackup(playbook, backupPath);
    if (result === "moved") moved.push(playbook);
    else conflicts.push(result === "source-changed" ? playbook.filePath : playbook.targetPath);
  }
  return { moved, conflicts };
}
