/**
 * `src/core/children.ts`: the record of asynchronous child starts, and `execFileChild`'s `execFile` contract.
 */

import { describe, expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import path from "node:path";
import { execFileChild, runningChildren, spawnChild } from "../../src/core/children";

const run = (file: string, args: string[], options: Parameters<typeof execFileChild>[2] = {}) =>
  new Promise<{ error: ReturnType<typeof errorOf>; stdout: string; stderr: string }>((resolve) => {
    execFileChild(file, args, options, (error, stdout, stderr) => resolve({ error: errorOf(error), stdout, stderr }));
  });

const errorOf = (error: (Error & { code?: unknown; killed?: boolean }) | null) =>
  error && { code: error.code, killed: error.killed, message: error.message };

const CHILDREN = path.resolve(import.meta.dir, "../../src/core/children.ts");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const posix = process.platform === "win32" ? test.skip : test;

describe("execFileChild", () => {
  test("workspace commands hide the child console on Windows", async () => {
    const spawn = spyOn(childProcess, "spawn");
    try {
      const args = ["-e", "console.log('ok')"];
      const result = await run(process.execPath, args);
      expect(result.stdout.trim()).toBe("ok");
      expect(spawn).toHaveBeenCalledWith(process.execPath, args, expect.objectContaining({ windowsHide: true }));
    } finally {
      spawn.mockRestore();
    }
  });

  posix("gives the output of a command that succeeds", async () => {
    expect(await run("sh", ["-c", "echo out; echo err >&2"])).toEqual({
      error: null,
      stdout: "out\n",
      stderr: "err\n",
    });
  });

  posix("gives the exit code of a command that fails, with its stderr", async () => {
    const { error, stderr } = await run("sh", ["-c", "echo bad >&2; exit 3"]);
    expect(error).toMatchObject({ code: 3, killed: false });
    expect(error?.message).toContain("bad");
    expect(stderr).toBe("bad\n");
  });

  test("gives ENOENT for a program that is not there", async () => {
    expect((await run("akm-no-such-program", [])).error).toMatchObject({ code: "ENOENT" });
  });

  posix("ends a command that runs past its timeout, and says it was killed", async () => {
    const { error } = await run("sleep", ["5"], { timeout: 100 });
    expect(error).toMatchObject({ killed: true });
  });

  posix("ends a command whose output passes maxBuffer", async () => {
    const { error } = await run("sh", ["-c", "yes | head -c 100000; sleep 5"], { maxBuffer: 1000 });
    expect(error).toMatchObject({ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", killed: true });
  });

  posix("does not wait for a child that cannot act on the signal, and kills it", async () => {
    // Stopped, it gets no signal but the last, like a child stuck on a dead mount.
    const { error, stdout } = await run("sh", ["-c", "echo $$; kill -STOP $$"], { timeout: 300 });
    expect(error).toMatchObject({ killed: true });
    const pid = Number(stdout);
    expect(runningChildren().map((child) => child.pid)).toContain(pid);
    while (runningChildren().some((child) => child.pid === pid)) await Bun.sleep(20);
    expect(alive(pid)).toBe(false);
  });

  posix("does not wait for a program the child started that holds its output open", async () => {
    const controller = new AbortController();
    const running = run("sh", ["-c", "sleep 30 & echo $!; wait"], { signal: controller.signal });
    await Bun.sleep(200);
    controller.abort();
    const { error, stdout } = await running;
    expect(error).toMatchObject({ killed: true });
    expect(alive(Number(stdout))).toBe(true);
    process.kill(Number(stdout));
  });

  posix("kills what the child started too, where it has a group of its own", async () => {
    // In a process of its own: a host's choice of groups holds for all children it starts from then on.
    const host = `
      const { execFileChild, runningChildren, startChildrenInOwnGroups } = await import(${JSON.stringify(CHILDREN)});
      startChildrenInOwnGroups();
      execFileChild("sh", ["-c", "trap '' TERM; sleep 30 & trap - TERM; wait"], { timeout: 300 }, async (error) => {
        const kept = runningChildren().length;
        while (runningChildren().length) await Bun.sleep(20);
        console.log(JSON.stringify({ killed: error.killed, kept }));
      });`;
    const { stdout } = await run(process.execPath, ["-e", host]);
    // It says so only once nothing of the group runs, long before the helper would have ended by itself.
    expect(JSON.parse(stdout)).toEqual({ killed: true, kept: 1 });
  });
});

describe("record", () => {
  posix("keeps a child while it runs and drops it once it has exited", async () => {
    const child = spawnChild("sleep", ["5"], { stdio: "ignore" });
    expect(runningChildren().map((c) => [c.pid, c.name])).toContainEqual([child.pid as number, "sleep 5"]);
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
    expect(runningChildren().map((c) => c.pid)).not.toContain(child.pid);
  });
});
