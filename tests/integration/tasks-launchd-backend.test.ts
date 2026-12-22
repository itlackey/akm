import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { akmTasksSync } from "../../src/commands/tasks/tasks";
import {
  applySchedulerMigration,
  inspectSchedulerMigration,
} from "../../src/migrate/steps/scheduler/scheduler-migrate";
import { setSchedulerRefEnabled } from "../../src/tasks/activation-config";
import type { LaunchdExec, LaunchdFs } from "../../src/tasks/backends/launchd";
import { buildPlistXml, extractPlistInvocation, LAUNCHD_BACKEND } from "../../src/tasks/backends/launchd";
import type { SchedulerBinding } from "../../src/tasks/scheduler-binding";
import { sandboxRowEnvironment } from "../_helpers/row-environment";
import { sandboxStashDir } from "../_helpers/sandbox";
import {
  type SchedulerBackendContractDriver,
  schedulerBackendConformance,
} from "../_helpers/scheduler-backend-conformance";

function makeTask(schedule: string, id = "ping"): SchedulerBinding {
  return {
    id,
    logicalSource: { kind: "task", ref: `stash//tasks/${id}` },
    cron: schedule,
    source: "akm.schedule",
    ordinal: 0,
    enabled: true,
    invocation: ["task", "run", id, "--scheduled"],
  };
}

function activateTask(stashDir: string, id = "ping"): void {
  setSchedulerRefEnabled(`${path.basename(stashDir).toLowerCase()}//tasks/${id}`, true);
}

describe("buildPlistXml", () => {
  test("step minutes -> wall-clock StartCalendarInterval array", () => {
    const xml = buildPlistXml(makeTask("*/15 * * * *"), ["/abs/akm"], "/var/log/akm");
    expect(xml).toContain("<key>Label</key>");
    expect(xml).toContain("<string>com.akm.task.ping</string>");
    expect(xml).toContain("<key>StartCalendarInterval</key>");
    expect(xml).toContain("<array>");
    expect(xml).toContain("<key>Minute</key><integer>0</integer>");
    expect(xml).toContain("<key>Minute</key><integer>15</integer>");
    expect(xml).toContain("<key>Minute</key><integer>30</integer>");
    expect(xml).toContain("<key>Minute</key><integer>45</integer>");
    expect(xml).not.toContain("<key>StartInterval</key>");
    expect(xml).toContain("<string>/abs/akm</string>");
    expect(xml).toContain("<string>task</string>");
    expect(xml).toContain("<string>run</string>");
    expect(xml).toContain("<string>ping</string>");
    expect(xml).toContain("<string>--scheduled</string>");
    expect(xml).not.toContain("--scheduler-context");
    expect(xml).not.toContain("<key>AKM_BUNDLE_DIR</key>");
    expect(xml).not.toContain("AKM_LLM_API_KEY");
    expect(xml).toContain("<string>/var/log/akm/ping.log</string>");
  });

  test("renders a qualified workflow binding without task-only arguments", () => {
    const workflow: SchedulerBinding = {
      ...makeTask("0 8 * * 1", "wf-1234"),
      logicalSource: { kind: "workflow", ref: "team//workflows/release" },
      source: "workflows/release.yml:on.schedule[0]",
      invocation: ["workflow", "run", "team//workflows/release"],
    };
    const xml = buildPlistXml(workflow, ["/abs/akm"], "/var/log/akm");
    expect(xml).toContain("<string>workflow</string>");
    expect(xml).toContain("<string>team//workflows/release</string>");
    expect(xml).not.toContain("<string>--scheduled</string>");
  });

  test("daily at HH:MM -> StartCalendarInterval", () => {
    const xml = buildPlistXml(makeTask("30 9 * * *"), ["/abs/akm"], "/var/log/akm");
    expect(xml).toContain("<key>StartCalendarInterval</key>");
    expect(xml).toContain("<key>Hour</key><integer>9</integer>");
    expect(xml).toContain("<key>Minute</key><integer>30</integer>");
  });

  test("weekly on Mon -> Weekday=1", () => {
    const xml = buildPlistXml(makeTask("0 8 * * 1"), ["/abs/akm"], "/var/log/akm");
    expect(xml).toContain("<key>Weekday</key><integer>1</integer>");
  });

  // ── PATH environment injection ───────────────────────────────────────────

  test("PATH and the row's environment go into EnvironmentVariables, never into ProgramArguments", () => {
    const xml = buildPlistXml(
      makeTask("*/15 * * * *"),
      ["/abs/akm"],
      "/var/log/akm",
      { AKM_BUNDLE_DIR: "/Users/Akm User/stash & notes" },
      "/usr/local/bin:/usr/bin:/bin",
    );
    expect(xml).toContain(
      [
        "  <key>EnvironmentVariables</key>",
        "  <dict>",
        "    <key>PATH</key>",
        "    <string>/usr/local/bin:/usr/bin:/bin</string>",
        "    <key>AKM_BUNDLE_DIR</key>",
        "    <string>/Users/Akm User/stash &amp; notes</string>",
        "  </dict>",
      ].join("\n"),
    );
    expect(xml).not.toContain("--scheduler-context");
    expect(extractPlistInvocation(xml)).toEqual({
      binding: ["/abs/akm"],
      environment: { AKM_BUNDLE_DIR: "/Users/Akm User/stash & notes" },
      invocation: ["task", "run", "ping", "--scheduled"],
    });
  });

  test("a `$` in a value is written and read back as is", () => {
    const environment = { AKM_BUNDLE_DIR: "/srv/a$'b$$c$&d" };
    const xml = buildPlistXml(makeTask("0 9 * * *"), ["/abs/akm"], "/var/log/akm", environment);
    expect(extractPlistInvocation(xml)?.environment).toEqual(environment);
  });

  test("reads the plist 0.9.0 – 0.9.17-alpha.6 wrote, naming its descriptor", () => {
    const legacy = buildPlistXml(makeTask("0 9 * * *"), ["/abs/bun", "/abs/akm"], "/var/log/akm").replace(
      "<string>/abs/akm</string>",
      "<string>/abs/akm</string>\n      <string>--scheduler-context</string>\n      <string>/Users/u/.local/share/akm/tasks/context/e898.json</string>",
    );
    expect(extractPlistInvocation(legacy)).toEqual({
      binding: ["/abs/bun", "/abs/akm"],
      contextPath: "/Users/u/.local/share/akm/tasks/context/e898.json",
      invocation: ["task", "run", "ping", "--scheduled"],
    });
  });

  test("PATH contents are XML-escaped inside the plist", () => {
    const xml = buildPlistXml(
      makeTask("*/15 * * * *"),
      ["/abs/akm"],
      "/var/log/akm",
      undefined,
      "/usr/local/bin&special<>bin",
    );
    expect(xml).toContain("<string>/usr/local/bin&amp;special&lt;&gt;bin</string>");
    expect(xml).not.toContain("&special<>bin");
  });

  test("no PATH and no row environment: no EnvironmentVariables block", () => {
    const xml = buildPlistXml(makeTask("*/15 * * * *"), ["/abs/akm"], "/var/log/akm");
    expect(xml).not.toContain("EnvironmentVariables");
    expect(xml).not.toContain("<key>PATH</key>");
  });
});

// ── LAUNCHD_BACKEND integration with envPath option ──────────────────────────

type FakeLaunchdExec = LaunchdExec & {
  calls: string[][];
  disabledLabels: Set<string>;
  loadedLabels: Set<string>;
  printDisabledResult?: { status: number; stdout: string; stderr: string };
  domainPrintResults?: Array<{ status: number; stdout: string; stderr: string }>;
};

function launchdDomainPrint(labels: readonly string[]): string {
  const services = labels.map((label, index) => `\t${index + 100} = ${label}`).join("\n");
  return `gui/501 = {\n\tservices = {\n${services}${services ? "\n" : ""}\t}\n}\n`;
}

function makeFakeExec(events?: string[]): FakeLaunchdExec {
  const calls: string[][] = [];
  const disabledLabels = new Set<string>();
  const loadedLabels = new Set<string>();
  const exec: FakeLaunchdExec = {
    calls,
    disabledLabels,
    loadedLabels,
    run(args: string[]) {
      calls.push(args);
      const verb = args[1];
      events?.push(`exec:${verb}`);
      const target = args[2] ?? "";
      const targetLabel = target.slice(target.lastIndexOf("/") + 1);
      if (verb === "bootout") {
        if (!loadedLabels.has(targetLabel)) {
          return {
            status: 113,
            stdout: "",
            stderr: `Could not find service "${targetLabel}" in domain for user gui: 501`,
          };
        }
        loadedLabels.delete(targetLabel);
      }
      if (verb === "bootstrap") {
        loadedLabels.add(path.basename(args[3]!, ".plist"));
      }
      if (verb === "enable") disabledLabels.delete(targetLabel);
      if (verb === "disable") disabledLabels.add(targetLabel);
      if (verb === "print-disabled") {
        if (exec.printDisabledResult) return exec.printDisabledResult;
        const entries = [...disabledLabels].map((label) => `\t"${label}" => true`).join("\n");
        return { status: 0, stdout: `disabled services = {\n${entries}${entries ? "\n" : ""}}\n`, stderr: "" };
      }
      if (verb === "print") {
        if (target === "gui/501") {
          const next = exec.domainPrintResults?.shift();
          if (next) return next;
          return { status: 0, stdout: launchdDomainPrint([...loadedLabels]), stderr: "" };
        }
        return loadedLabels.has(targetLabel)
          ? { status: 0, stdout: `${target} = {}`, stderr: "" }
          : { status: 113, stdout: "", stderr: "Could not find service" };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
    uid() {
      return 501;
    },
  };
  return exec;
}

function launchdMutationCalls(calls: readonly string[][]): readonly string[][] {
  return calls.filter((call) => call[1] !== "print" && call[1] !== "print-disabled");
}

type FakeLaunchdFs = LaunchdFs & {
  written: Map<string, string>;
  readFile(file: string): string;
};

function makeFakeFs(events?: string[]): FakeLaunchdFs {
  const written = new Map<string, string>();
  return {
    written,
    writeFile(file: string, content: string) {
      events?.push(`write:${file}`);
      written.set(file, content);
    },
    readFile(file: string) {
      const content = written.get(file);
      if (content === undefined) throw new Error(`missing fake file: ${file}`);
      return content;
    },
    removeFile(file: string) {
      events?.push(`remove:${file}`);
      written.delete(file);
    },
    replaceFile(source: string, destination: string) {
      events?.push(`replace:${source}->${destination}`);
      const content = written.get(source);
      if (content === undefined) throw new Error(`missing fake file: ${source}`);
      written.set(destination, content);
      written.delete(source);
    },
    ensureDir(_dir: string) {},
    list(dir: string) {
      return [...written.keys()].filter((file) => file.startsWith(`${dir}/`)).map((file) => file.slice(dir.length + 1));
    },
    exists(file: string) {
      return file === "/tmp/agents" || written.has(file);
    },
  };
}

function makeBackend(exec = makeFakeExec(), fs = makeFakeFs()) {
  return {
    backend: LAUNCHD_BACKEND({
      exec,
      fs,
      agentsDir: "/tmp/agents",
      logDir: "/tmp/logs",
      akmArgv: ["/abs/akm"],
      envPath: false,
    }),
    exec,
    fs,
  };
}

function launchdContractDriver(): SchedulerBackendContractDriver {
  const { backend, exec, fs } = makeBackend(makeFakeExec(), makeFakeFs());
  return {
    backend,
    captureState: () => ({
      files: [...fs.written.entries()].sort(([left], [right]) => left.localeCompare(right)),
      loadedLabels: [...exec.loadedLabels].sort(),
      disabledLabels: [...exec.disabledLabels].sort(),
    }),
    rowText: (nativeId) => fs.written.get(`/tmp/agents/com.akm.task.${nativeId}.plist`),
    addForeignRow() {
      const file = "/tmp/agents/com.example.backup.plist";
      fs.written.set(file, "<plist><dict><key>Label</key><string>com.example.backup</string></dict></plist>");
      exec.loadedLabels.add("com.example.backup");
      return () => ({ plist: fs.written.get(file), loaded: exec.loadedLabels.has("com.example.backup") });
    },
  };
}

schedulerBackendConformance({ name: "launchd", create: launchdContractDriver });

describe("LAUNCHD_BACKEND — envPath option", () => {
  test("envPath string: PATH lands in the plist's EnvironmentVariables", () => {
    const fakeFs = makeFakeFs();
    const backend = LAUNCHD_BACKEND({
      exec: makeFakeExec(),
      fs: fakeFs,
      agentsDir: "/tmp/agents",
      logDir: "/tmp/logs",
      akmArgv: ["/abs/akm"],
      envPath: "/custom/bin:/usr/bin:/bin",
    });
    backend.install(makeTask("*/5 * * * *"));
    const entries = [...fakeFs.written.values()];
    expect(entries.length).toBe(1);
    const plist = entries[0];
    expect(plist).toContain("<key>EnvironmentVariables</key>");
    expect(plist).toContain("<key>PATH</key>");
    expect(plist).toContain("<string>/custom/bin:/usr/bin:/bin</string>");
    expect(plist).not.toContain("--scheduler-context");
    expect(backend.expectedSignature?.(makeTask("*/5 * * * *"))).toBe(
      (backend.list() as Array<{ signature: string }>)[0]?.signature,
    );
  });

  test("envPath false: no EnvironmentVariables block", () => {
    const fakeFs = makeFakeFs();
    const backend = LAUNCHD_BACKEND({
      exec: makeFakeExec(),
      fs: fakeFs,
      agentsDir: "/tmp/agents",
      logDir: "/tmp/logs",
      akmArgv: ["/abs/akm"],
      envPath: false,
    });
    backend.install(makeTask("*/5 * * * *"));
    const entries = [...fakeFs.written.values()];
    expect(entries.length).toBe(1);
    const plist = entries[0];
    expect(plist).not.toContain("EnvironmentVariables");
    expect(plist).not.toContain("<key>PATH</key>");
  });

  test("envPath not set: the process PATH is captured into the plist", () => {
    const savedPath = process.env.PATH;
    process.env.PATH = "/injected/bin:/usr/bin";
    try {
      const fakeFs = makeFakeFs();
      const backend = LAUNCHD_BACKEND({
        exec: makeFakeExec(),
        fs: fakeFs,
        agentsDir: "/tmp/agents",
        logDir: "/tmp/logs",
        akmArgv: ["/abs/akm"],
      });
      backend.install(makeTask("*/5 * * * *"));
      const entries = [...fakeFs.written.values()];
      expect(entries.length).toBe(1);
      const plist = entries[0];
      expect(plist).toContain("<key>EnvironmentVariables</key>");
      expect(plist).toContain("<string>/injected/bin:/usr/bin</string>");
    } finally {
      process.env.PATH = savedPath;
    }
  });
});

describe("LAUNCHD_BACKEND lifecycle", () => {
  test("rejects XML-forbidden control characters before writing the plist", () => {
    const exec = makeFakeExec();
    const fakeFs = makeFakeFs();
    expect(() =>
      LAUNCHD_BACKEND({
        exec,
        fs: fakeFs,
        agentsDir: "/tmp/agents",
        logDir: "/tmp/logs",
        akmArgv: ["/abs/akm"],
        envPath: `/usr/bin${String.fromCharCode(1)}/bin`,
      }).install(makeTask("0 9 * * *")),
    ).toThrow("XML-forbidden control characters");
    expect(fakeFs.written.size).toBe(0);
    expect(exec.calls).toEqual([]);
  });

  test("install explicitly enables an enabled task before bootstrap", () => {
    const { backend, exec } = makeBackend();
    backend.install(makeTask("0 9 * * *"));

    expect(launchdMutationCalls(exec.calls)).toEqual([
      ["launchctl", "bootout", "gui/501/com.akm.task.ping"],
      ["launchctl", "enable", "gui/501/com.akm.task.ping"],
      ["launchctl", "bootstrap", "gui/501", "/tmp/agents/com.akm.task.ping.plist"],
    ]);
  });

  test("round-trips a nested logical id through a flat portable label and plist filename", () => {
    const { backend, fs } = makeBackend();
    const nested = {
      ...makeTask("0 9 * * *", "sub/deep/nightly"),
      logicalSource: { kind: "task" as const, ref: "team//sub/deep/nightly" },
      invocation: ["task", "run", "sub/deep/nightly", "--bundle", "team", "--scheduled"],
    };

    backend.install(nested);

    const [file] = [...fs.written.keys()];
    expect(path.relative("/tmp/agents", file ?? "")).not.toContain("/");
    expect(fs.readFile(file ?? "")).not.toContain("<string>com.akm.task.sub/deep/nightly</string>");
    expect(backend.list()).toEqual([expect.objectContaining({ id: "sub/deep/nightly", target: "team" })]);
  });

  test("install temp-writes, unloads, atomically replaces, then bootstraps", () => {
    const events: string[] = [];
    const { backend } = makeBackend(makeFakeExec(events), makeFakeFs(events));

    backend.install(makeTask("0 9 * * *"));

    const finalFile = "/tmp/agents/com.akm.task.ping.plist";
    const tempWrite = events.find((event) => event.startsWith("write:") && event !== `write:${finalFile}`);
    expect(tempWrite).toBeDefined();
    const tempFile = tempWrite?.slice("write:".length) ?? "";
    const replace = `replace:${tempFile}->${finalFile}`;
    expect(events).not.toContain(`write:${finalFile}`);
    expect(events.indexOf(tempWrite ?? "")).toBeLessThan(events.indexOf("exec:bootout"));
    expect(events.indexOf("exec:bootout")).toBeLessThan(events.indexOf(replace));
    expect(events.indexOf(replace)).toBeLessThan(events.indexOf("exec:bootstrap"));
  });

  test("install clears an old override before setting a task disabled", () => {
    const { backend, exec } = makeBackend();
    backend.install({ ...makeTask("0 9 * * *"), enabled: false });

    expect(launchdMutationCalls(exec.calls)).toEqual([
      ["launchctl", "bootout", "gui/501/com.akm.task.ping"],
      ["launchctl", "enable", "gui/501/com.akm.task.ping"],
      ["launchctl", "bootstrap", "gui/501", "/tmp/agents/com.akm.task.ping.plist"],
      ["launchctl", "disable", "gui/501/com.akm.task.ping"],
    ]);
  });

  test("uninstall clears a persistent disable override", () => {
    const { backend, exec, fs } = makeBackend();
    backend.install({ ...makeTask("0 9 * * *"), enabled: false });
    exec.calls.length = 0;

    backend.uninstall("ping");

    expect(launchdMutationCalls(exec.calls)).toEqual([
      ["launchctl", "bootout", "gui/501/com.akm.task.ping"],
      ["launchctl", "enable", "gui/501/com.akm.task.ping"],
    ]);
    expect(fs.written.size).toBe(0);
  });

  test("uninstall removes an already-unloaded task and clears its override", () => {
    const { backend, exec, fs } = makeBackend();
    backend.install({ ...makeTask("0 9 * * *"), enabled: false });
    exec.loadedLabels.delete("com.akm.task.ping");
    exec.calls.length = 0;

    backend.uninstall("ping");

    expect(launchdMutationCalls(exec.calls)).toEqual([
      ["launchctl", "bootout", "gui/501/com.akm.task.ping"],
      ["launchctl", "enable", "gui/501/com.akm.task.ping"],
    ]);
    expect(fs.written.size).toBe(0);
    expect(exec.disabledLabels.has("com.akm.task.ping")).toBe(false);
  });

  test("log-directory creation failure aborts install before plist or launchctl mutation", () => {
    const exec = makeFakeExec();
    const fakeFs = makeFakeFs();
    const backend = LAUNCHD_BACKEND({
      exec,
      fs: {
        ...fakeFs,
        ensureDir(dir) {
          if (dir === "/tmp/logs") throw new Error("injected log directory failure");
        },
      },
      agentsDir: "/tmp/agents",
      logDir: "/tmp/logs",
      akmArgv: ["/abs/akm"],
      envPath: false,
    });

    expect(() => backend.install(makeTask("0 9 * * *"))).toThrow("injected log directory failure");
    expect(fakeFs.written.size).toBe(0);
    expect(exec.calls).toEqual([]);
  });
});

describe("LAUNCHD_BACKEND drift signatures", () => {
  // 0.9 scheduler ABI respelling (S6): an installed plist whose invocation no
  // longer parses is an orphan of its marker id, not a hard failure —
  // `list()` omits it so `akmTasksSync` treats the id as "not present" and
  // reinstalls it from the task file.
  test("omits an installed plist whose invocation does not parse (the pre-rename `tasks run` spelling)", () => {
    const { backend, fs } = makeBackend();
    backend.install(makeTask("0 9 * * *"));
    const file = "/tmp/agents/com.akm.task.ping.plist";
    fs.written.set(file, fs.readFile(file).replace("<string>task</string>", "<string>tasks</string>"));

    expect(backend.list()).toEqual([]);
  });

  test("no-op comparison reads a stable signature from the actual launchd enabled state", () => {
    const { backend, exec } = makeBackend();
    const task = makeTask("0 9 * * *");
    backend.install(task);
    exec.calls.length = 0;

    const listed = backend.list() as Array<{ id: string; signature?: string }>;

    expect(listed).toHaveLength(1);
    expect(listed[0]!.signature).toBeDefined();
    expect(listed[0]!.signature).toBe(backend.expectedSignature?.(task));
    expect(exec.calls).toEqual([
      ["launchctl", "print", "gui/501"],
      ["launchctl", "print-disabled", "gui/501"],
    ]);
  });

  test("list reads the log file a plist writes to", () => {
    const { backend } = makeBackend();
    backend.install(makeTask("0 9 * * *"));
    expect(backend.list()).toMatchObject([{ id: "ping", logPath: "/tmp/logs/ping.log" }]);
  });

  test("an existing plist for an unloaded service is reported as drift", () => {
    const { backend, exec } = makeBackend();
    backend.install(makeTask("0 9 * * *"));
    exec.loadedLabels.delete("com.akm.task.ping");
    exec.calls.length = 0;

    expect(backend.list()).toMatchObject([{ id: "ping", enabled: false, nativeId: "ping", binding: ["/abs/akm"] }]);
    expect(exec.calls).toEqual([
      ["launchctl", "print", "gui/501"],
      ["launchctl", "print-disabled", "gui/501"],
    ]);
  });

  test("tasks sync repairs an unloaded service whose plist is already current", async () => {
    const stash = sandboxStashDir();
    try {
      const tasksDir = path.join(stash.dir, "tasks");
      fs.mkdirSync(tasksDir, { recursive: true });
      fs.writeFileSync(path.join(tasksDir, "ping.yml"), 'version: 4\nrun: echo ping\nschedule: "0 9 * * *"\n', "utf8");
      activateTask(stash.dir);
      const { backend, exec } = makeBackend();
      expect((await akmTasksSync({ backend })).installed).toEqual(["ping"]);
      exec.loadedLabels.delete("com.akm.task.ping");
      exec.calls.length = 0;

      const result = await akmTasksSync({ backend });

      expect(result.updated).toEqual(["ping"]);
      expect(result.unchanged).toEqual([]);
      expect(exec.loadedLabels.has("com.akm.task.ping")).toBe(true);
      expect(exec.calls).toContainEqual(["launchctl", "bootout", "gui/501/com.akm.task.ping"]);
      expect(exec.calls).toContainEqual(["launchctl", "bootstrap", "gui/501", "/tmp/agents/com.akm.task.ping.plist"]);
    } finally {
      stash.cleanup();
    }
  });

  test("a row in the id form is an update, and tasks sync rewrites it to the ref form (A11, P11)", async () => {
    const stash = sandboxStashDir();
    try {
      const tasksDir = path.join(stash.dir, "tasks");
      fs.mkdirSync(tasksDir, { recursive: true });
      fs.writeFileSync(path.join(tasksDir, "ping.yml"), 'version: 4\nrun: echo ping\nschedule: "0 9 * * *"\n', "utf8");
      activateTask(stash.dir);
      const { backend } = makeBackend();
      const bundleName = path.basename(stash.dir).toLowerCase();
      const legacy: SchedulerBinding = {
        ...makeTask("0 9 * * *"),
        logicalSource: { kind: "task", ref: `${bundleName}//tasks/ping` },
        invocation: ["task", "run", "ping", "--bundle", bundleName, "--scheduled"],
      };
      await backend.install(legacy, { environment: sandboxRowEnvironment(stash.dir) });

      const result = await akmTasksSync({ backend });

      expect(result.updated).toEqual(["ping"]);
      expect(result.installed).toEqual([]);
      expect(result.removed).toEqual([]);
      expect((backend.list() as Array<{ invocation?: string[] }>)[0]!.invocation).toEqual([
        "run",
        `${bundleName}//tasks/ping`,
        "--scheduled",
      ]);
      expect((await akmTasksSync({ backend })).unchanged).toEqual(["ping"]);
    } finally {
      stash.cleanup();
    }
  });

  test("akm migrate apply moves an id-form row to the dispatch row, and then reports current", async () => {
    const stash = sandboxStashDir();
    try {
      const tasksDir = path.join(stash.dir, "tasks");
      fs.mkdirSync(tasksDir, { recursive: true });
      fs.writeFileSync(path.join(tasksDir, "ping.yml"), 'version: 4\nrun: echo ping\nschedule: "0 9 * * *"\n', "utf8");
      activateTask(stash.dir);
      const { backend, exec } = makeBackend();
      const bundleName = path.basename(stash.dir).toLowerCase();
      const legacy: SchedulerBinding = {
        ...makeTask("0 9 * * *"),
        logicalSource: { kind: "task", ref: `${bundleName}//tasks/ping` },
        invocation: ["task", "run", "ping", "--bundle", bundleName, "--scheduled"],
      };
      await backend.install(legacy, { environment: sandboxRowEnvironment(stash.dir) });

      expect((await inspectSchedulerMigration({ backend })).scheduler?.rows).toEqual(["ping"]);
      expect((await applySchedulerMigration({ backend })).status).toBe("current");

      const rows = backend.list() as Array<{ id: string; invocation?: string[] }>;
      expect(rows.map((row) => [row.id, row.invocation])).toEqual([["dispatch", ["task", "dispatch"]]]);
      expect(exec.loadedLabels.has("com.akm.task.ping")).toBe(false);
      expect(await inspectSchedulerMigration({ backend })).toEqual({ status: "current" });
    } finally {
      stash.cleanup();
    }
  });

  test("a launchctl-disabled override changes the listed signature and tasks sync repairs it", async () => {
    const stash = sandboxStashDir();
    try {
      const tasksDir = path.join(stash.dir, "tasks");
      fs.mkdirSync(tasksDir, { recursive: true });
      fs.writeFileSync(path.join(tasksDir, "ping.yml"), 'version: 4\nrun: echo ping\nschedule: "0 9 * * *"\n', "utf8");
      activateTask(stash.dir);
      const { backend, exec } = makeBackend();
      expect((await akmTasksSync({ backend })).installed).toEqual(["ping"]);

      exec.disabledLabels.add("com.akm.task.ping");
      exec.calls.length = 0;
      const bundleName = path.basename(stash.dir).toLowerCase();
      const qualifiedTask: SchedulerBinding = {
        ...makeTask("0 9 * * *"),
        logicalSource: { kind: "task", ref: `${bundleName}//tasks/ping` },
        invocation: ["run", `${bundleName}//tasks/ping`, "--scheduled"],
      };
      // The sandbox stash is the env-selected working stash (AKM_BUNDLE_DIR,
      // no configured bundle), so its row carries the path in the plist.
      const rowOptions = { environment: sandboxRowEnvironment(stash.dir) };
      const drifted = backend.list() as Array<{
        id: string;
        enabled?: boolean;
        nativeId?: string;
        signature?: string;
        target?: string;
        binding?: string[];
        environment?: Record<string, string>;
      }>;

      expect(drifted).toMatchObject([
        {
          id: "ping",
          enabled: false,
          nativeId: "ping",
          signature: backend.expectedSignature?.({ ...qualifiedTask, enabled: false }, rowOptions),
          target: bundleName,
          binding: ["/abs/akm"],
          environment: rowOptions.environment,
        },
      ]);
      expect(drifted[0]!.signature).not.toBe(backend.expectedSignature?.(qualifiedTask, rowOptions));

      const result = await akmTasksSync({ backend });

      expect(result.updated).toEqual(["ping"]);
      expect(result.unchanged).toEqual([]);
      expect(exec.disabledLabels.has("com.akm.task.ping")).toBe(false);
      expect((backend.list() as Array<{ signature?: string }>)[0]!.signature).toBe(
        backend.expectedSignature?.(qualifiedTask, rowOptions),
      );
      expect(exec.calls).toContainEqual(["launchctl", "print-disabled", "gui/501"]);
    } finally {
      stash.cleanup();
    }
  });

  // print-disabled failing outright, or returning
  // output this parser doesn't recognize (a header line a newer macOS
  // release adds, an SSH session with no GUI domain), used to abort
  // scheduler state inspection entirely. It now degrades to "nothing is
  // known to be disabled" — the task shows up enabled, same as if
  // print-disabled had simply reported no disabled services.
  test("unreadable or unknown launchctl disabled state degrades to 'nothing disabled' instead of failing closed", () => {
    for (const printDisabledResult of [
      { status: 1, stdout: "", stderr: "domain unavailable" },
      { status: 0, stdout: "unexpected launchctl output", stderr: "" },
    ]) {
      const exec = makeFakeExec();
      const { backend } = makeBackend(exec);
      const task = makeTask("0 9 * * *");
      backend.install(task);
      exec.printDisabledResult = printDisabledResult;
      exec.calls.length = 0;

      expect(backend.list()).toMatchObject([
        {
          id: "ping",
          enabled: true,
          nativeId: "ping",
          signature: backend.expectedSignature?.(task),
          binding: ["/abs/akm"],
        },
      ]);
      expect(exec.calls).toEqual([
        ["launchctl", "print", "gui/501"],
        ["launchctl", "print-disabled", "gui/501"],
      ]);
    }
  });

  test("a com.akm.task. entry inside an unrecognized print-disabled envelope is still found", () => {
    const exec = makeFakeExec();
    const { backend } = makeBackend(exec);
    const task = makeTask("0 9 * * *");
    backend.install(task);
    // A header line before the envelope, and no closing brace at all — real
    // launchctl output this parser previously required an exact-grammar
    // match against, in full.
    exec.printDisabledResult = {
      status: 0,
      stdout: 'some diagnostic banner\ndisabled services = {\n\t"com.akm.task.ping" => disabled\n',
      stderr: "",
    };

    expect(backend.list()).toMatchObject([
      {
        id: "ping",
        enabled: false,
        nativeId: "ping",
        signature: backend.expectedSignature?.({ ...task, enabled: false }),
        binding: ["/abs/akm"],
      },
    ]);
  });

  test("reads modern launchctl enabled and disabled values", () => {
    const exec = makeFakeExec();
    const { backend } = makeBackend(exec);
    const task = makeTask("0 9 * * *");
    backend.install(task);
    exec.printDisabledResult = {
      status: 0,
      stdout: 'disabled services = {\n\t"com.akm.task.ping" => disabled\n\t"com.example.enabled" => enabled\n}\n',
      stderr: "",
    };

    expect(backend.list()).toMatchObject([
      {
        id: "ping",
        enabled: false,
        nativeId: "ping",
        signature: backend.expectedSignature?.({ ...task, enabled: false }),
        binding: ["/abs/akm"],
      },
    ]);
  });

  test("signature changes with schedule or enabled state", () => {
    const { backend } = makeBackend();
    const task = makeTask("0 9 * * *");

    expect(backend.expectedSignature?.({ ...task, cron: "0 10 * * *" })).not.toBe(backend.expectedSignature?.(task));
    expect(backend.expectedSignature?.({ ...task, enabled: false })).not.toBe(backend.expectedSignature?.(task));
  });
});
