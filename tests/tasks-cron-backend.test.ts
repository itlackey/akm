import { describe, expect, test } from "bun:test";
import {
  buildCronLine,
  CRON_BACKEND,
  type CronExec,
  type CronExecResult,
  cronBlockBody,
  extractCronInvocation,
  extractInstalledTarget,
  listBlocks,
  removeBlock,
  removeEnvBlock,
  renderBlock,
  renderEnvBlock,
  toggleBlock,
  upsertBlock,
  upsertEnvBlock,
} from "../src/tasks/backends/cron";
import type { InstalledSchedulerBinding } from "../src/tasks/backends/types";
import type { SchedulerBinding } from "../src/tasks/scheduler-binding";
import {
  type SchedulerBackendContractDriver,
  schedulerBackendConformance,
} from "./_helpers/scheduler-backend-conformance";

const TASK: SchedulerBinding = {
  id: "ping",
  logicalSource: { kind: "task", ref: "stash//tasks/ping" },
  cron: "*/15 * * * *",
  source: "akm.schedule",
  ordinal: 0,
  enabled: true,
  invocation: ["task", "run", "ping", "--scheduled"],
};

function targeted(binding: SchedulerBinding, target: string): SchedulerBinding {
  return {
    ...binding,
    logicalSource: { ...binding.logicalSource, ref: `${target}//tasks/${binding.id}` },
    invocation: ["task", "run", binding.id, "--bundle", target, "--scheduled"],
  };
}

describe("cron backend helpers", () => {
  test("buildCronLine emits the absolute akm path followed by the public tail, with no descriptor", () => {
    const line = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm");
    expect(line).toBe("*/15 * * * * /usr/local/bin/akm task run ping --scheduled > /var/log/akm/ping.log 2>&1");
    expect(line).not.toContain("--scheduler-context");
    expect(line).not.toContain("AKM_BUNDLE_DIR=");
  });

  test("buildCronLine sets the row's environment inline before the launcher, each value quoted for cron and sh", () => {
    const environment = { AKM_BUNDLE_DIR: "/srv/akm stash/100%'s", AKM_STATE_DIR: "/srv/state" };
    const line = buildCronLine(targeted(TASK, "stash"), ["/usr/local/bin/akm"], "/var/log/akm", environment);
    expect(line).toBe(
      "*/15 * * * * AKM_BUNDLE_DIR='/srv/akm stash/100'\\%''\\''s' AKM_STATE_DIR=/srv/state /usr/local/bin/akm task run ping --bundle stash --scheduled > /var/log/akm/ping.log 2>&1",
    );
    expect(extractCronInvocation(line)).toEqual({
      binding: ["/usr/local/bin/akm"],
      environment,
      invocation: ["task", "run", "ping", "--bundle", "stash", "--scheduled"],
      target: "stash",
    });
  });

  test("a backslash inside a quoted value is literal, as in sh", () => {
    const environment = { AKM_BUNDLE_DIR: "/srv/a\\b c" };
    const line = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm", environment);
    expect(extractCronInvocation(line)?.environment).toEqual(environment);
  });

  test("extractCronInvocation reads the row 0.9.0 – 0.9.17-alpha.6 wrote, naming its descriptor", () => {
    const line =
      "30 8 * * * /home/u/.bun/bin/bun /home/u/.bun/lib/node_modules/akm-cli/dist/akm --scheduler-context /home/u/.local/share/akm/tasks/context/e898.json task run capture --bundle akm --scheduled > /home/u/.cache/akm/tasks/logs/capture.log 2>&1";
    expect(extractCronInvocation(line)).toEqual({
      binding: ["/home/u/.bun/bin/bun", "/home/u/.bun/lib/node_modules/akm-cli/dist/akm"],
      contextPath: "/home/u/.local/share/akm/tasks/context/e898.json",
      invocation: ["task", "run", "capture", "--bundle", "akm", "--scheduled"],
      target: "akm",
    });
  });

  // #951: the raw crontab redirect is a bootstrap safety net that only
  // needs to catch akm crashing before it reaches its own per-run log
  // (src/tasks/run/task-log.ts); an unconditional `>>` append grew forever
  // (a two-month-old "No stash directory found" line survived in every
  // container). Truncate instead so the file always holds exactly the
  // latest run's raw output.
  test("buildCronLine truncates the raw log redirect instead of appending forever", () => {
    const line = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm");
    expect(line).toContain("> /var/log/akm/ping.log 2>&1");
    expect(line).not.toContain(">>");
  });

  test("buildCronLine renders a qualified workflow binding without task-only arguments", () => {
    const workflow: SchedulerBinding = {
      ...TASK,
      id: "wf-1234",
      logicalSource: { kind: "workflow", ref: "team//workflows/release" },
      source: "workflows/release.yml:on.schedule[0]",
      invocation: ["workflow", "run", "team//workflows/release"],
    };
    const line = buildCronLine(workflow, ["/usr/local/bin/akm"], "/var/log");
    expect(line).toContain("workflow run team//workflows/release");
    expect(line).not.toContain("--scheduled");
  });

  test("buildCronLine renders the binding invocation without hidden target state", () => {
    const withTarget = buildCronLine(targeted(TASK, "work"), ["/usr/local/bin/akm"], "/var/log");
    expect(withTarget).toContain("task run ping --bundle work --scheduled");
    const withoutTarget = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log");
    expect(withoutTarget).toContain("task run ping --scheduled");
    expect(withoutTarget).not.toContain("--bundle");
  });

  test("extractInstalledTarget recovers the bundle from a cron body (and undefined for the primary form)", () => {
    const withTarget = buildCronLine(targeted(TASK, "team-stash"), ["/usr/local/bin/akm"], "/var/log");
    expect(extractInstalledTarget(withTarget)).toBe("team-stash");
    expect(extractInstalledTarget(cronBlockBody(withTarget, false))).toBe("team-stash");
    const primary = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log");
    expect(extractInstalledTarget(primary)).toBeUndefined();
  });

  // #951: `extractCronInvocation` must parse a freshly built `>` (truncate)
  // row and the identical row with `>` replaced by `>>` (the append form
  // every pre-change row on disk still has) into the same invocation — a
  // rolling upgrade reads both shapes side by side, and the parse must not
  // depend on which redirect operator wrote the row.
  test("extractCronInvocation parses a truncating `>` row the same as the pre-change `>>` row", () => {
    const line = buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm");
    expect(line).toContain(" > ");
    const legacyAppendLine = line.replace(" > ", " >> ");
    expect(legacyAppendLine).toContain(" >> ");
    expect(extractCronInvocation(legacyAppendLine)).toEqual(extractCronInvocation(line));
  });

  test("buildCronLine quotes paths containing spaces", () => {
    const line = buildCronLine(TASK, ["/Applications/My Stuff/akm"], "/var/log");
    expect(line).toContain("'/Applications/My Stuff/akm'");
  });

  test("buildCronLine never inlines PATH into the row (it is the section's PATH= header)", () => {
    const line = buildCronLine(TASK, ["/home/user/.bun/bin/bun", "/opt/akm/cli.js"], "/var/log", {
      AKM_BUNDLE_DIR: "/srv/stash",
    });
    expect(line).not.toContain("PATH=");
    expect(line).toContain("AKM_BUNDLE_DIR=/srv/stash /home/user/.bun/bin/bun /opt/akm/cli.js task run");
  });

  test("buildCronLine escapes apostrophes for POSIX shell", () => {
    const line = buildCronLine(TASK, ["/opt/akm's/bin/akm"], "/var/log/akm's");
    expect(line).toContain("'/opt/akm'\\''s/bin/akm'");
    expect(line).toContain("'/var/log/akm'\\''s/ping.log'");
  });

  test("buildCronLine escapes cron percent syntax even inside POSIX shell quotes", () => {
    const line = buildCronLine(TASK, ["/opt/100% ready/akm's bin"], "/var/log/100% ready");
    expect(line).not.toContain("PATH=");
    expect(line).toContain("'/opt/100'\\%' ready/akm'\\''s bin'");
    expect(line).toContain("task run ping");
    expect(line).toContain("'/var/log/100'\\%' ready/ping.log'");
  });

  test("buildCronLine rejects newline injection from every interpolated input", () => {
    const cases: Array<() => string> = [
      () =>
        buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm", {
          AKM_BUNDLE_DIR: "/stash\n* * * * * injected",
        }),
      () => buildCronLine(TASK, ["/usr/local/bin/akm\n* * * * * injected"], "/var/log/akm"),
      () => buildCronLine({ ...TASK, id: "ping\n* * * * * injected" }, ["/usr/local/bin/akm"], "/var/log/akm"),
      () => buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm\n* * * * * injected"),
    ];
    for (const build of cases) expect(build).toThrow();
  });

  test("buildCronLine rejects C0, DEL, and C1 controls", () => {
    for (const control of ["\0", "\t", "\n", "\r", "\u001f", "\u007f", "\u0085", "\u009f"]) {
      expect(() =>
        buildCronLine(TASK, ["/usr/local/bin/akm"], "/var/log/akm", { AKM_BUNDLE_DIR: `/stash${control}/dir` }),
      ).toThrow();
    }
  });

  test("renderBlock rejects control characters in marker ids", () => {
    expect(() => renderBlock("ping\n# injected", "* * * * * X", true)).toThrow("control characters");
  });

  test("renderBlock wraps the cron line in begin/end markers", () => {
    const block = renderBlock("ping", "* * * * * /bin/akm tasks run ping", true);
    expect(block.split("\n")).toEqual([
      "# akm:task ping BEGIN",
      "* * * * * /bin/akm tasks run ping",
      "# akm:task ping END",
    ]);
  });

  test("renderBlock with enabled=false comments the cron line", () => {
    const block = renderBlock("ping", "* * * * * /bin/akm tasks run ping", false);
    const middle = block.split("\n")[1];
    expect(middle!.startsWith("# akm:disabled ")).toBe(true);
  });

  test("upsertBlock inserts when absent", () => {
    const next = upsertBlock("# user line\n0 * * * * other-job\n", "ping", renderBlock("ping", "X", true));
    expect(next).toContain("# user line");
    expect(next).toContain("0 * * * * other-job");
    expect(next).toContain("# akm:task ping BEGIN");
    expect(next).toContain("# akm:task ping END");
  });

  test("upsertBlock replaces when present, leaves other lines untouched", () => {
    const initial = [
      "# user line",
      "0 * * * * other-job",
      "# akm:task ping BEGIN",
      "* * * * * old-cmd",
      "# akm:task ping END",
      "# trailing user line",
    ].join("\n");
    const next = upsertBlock(initial, "ping", renderBlock("ping", "* * * * * NEW", true));
    expect(next).toContain("0 * * * * other-job");
    expect(next).toContain("# trailing user line");
    expect(next).toContain("* * * * * NEW");
    expect(next).not.toContain("old-cmd");
  });

  test("removeBlock leaves untouched when block absent", () => {
    const initial = "0 * * * * other-job";
    expect(removeBlock(initial, "ping")).toBe(initial);
  });

  test("removeBlock removes only the named block", () => {
    const initial = [
      "0 * * * * other-job",
      "# akm:task other BEGIN",
      "0 0 * * * /bin/akm tasks run other",
      "# akm:task other END",
      "# akm:task ping BEGIN",
      "* * * * * /bin/akm tasks run ping",
      "# akm:task ping END",
    ].join("\n");
    const next = removeBlock(initial, "ping");
    expect(next).toContain("# akm:task other BEGIN");
    expect(next).not.toContain("# akm:task ping BEGIN");
    expect(next).toContain("0 * * * * other-job");
  });

  test("toggleBlock comments and uncomments the body", () => {
    const enabled = renderBlock("ping", "* * * * * X", true);
    const disabled = toggleBlock(enabled, "ping", false);
    expect(disabled).toContain("# akm:disabled * * * * * X");
    const reenabled = toggleBlock(disabled, "ping", true);
    expect(reenabled).toContain("* * * * * X");
    expect(reenabled).not.toContain("akm:disabled");
  });

  test("cronBlockBody comments only when disabled", () => {
    expect(cronBlockBody("* * * * * X", true)).toBe("* * * * * X");
    expect(cronBlockBody("* * * * * X", false)).toBe("# akm:disabled * * * * * X");
  });

  test("listBlocks parses id and body between markers", () => {
    const crontab = [
      "# user line",
      "# akm:task ping BEGIN",
      "*/15 * * * * /bin/akm tasks run ping",
      "# akm:task ping END",
      "# akm:task other BEGIN",
      "# akm:disabled 0 2 * * * /bin/akm tasks run other",
      "# akm:task other END",
    ].join("\n");
    expect(listBlocks(crontab)).toEqual([
      { id: "ping", body: "*/15 * * * * /bin/akm tasks run ping" },
      { id: "other", body: "# akm:disabled 0 2 * * * /bin/akm tasks run other" },
    ]);
  });

  test("malformed marker blocks fail instead of consuming following crontab entries", () => {
    const malformed = ["# akm:task ping BEGIN", "*/15 * * * * /bin/akm tasks run ping", "0 1 * * * user-job"].join(
      "\n",
    );

    expect(() => listBlocks(malformed)).toThrow("malformed akm task block");
    expect(() => removeBlock(malformed, "ping")).toThrow("malformed akm task block");
    expect(() => toggleBlock(malformed, "ping", false)).toThrow("malformed akm task block");
    expect(() => upsertBlock(malformed, "ping", renderBlock("ping", "X", true))).toThrow("malformed akm task block");
    expect(malformed).toContain("0 1 * * * user-job");
  });
});

// ── drift detection (the `tasks sync` schedule-change fix) ───────────────────

type MemoryCronExec = CronExec & {
  current(): string;
  replace(content: string): void;
};

/** In-memory crontab so the backend never touches the real one. */
function memoryExec(initial = ""): MemoryCronExec {
  let store = initial;
  return {
    read(): CronExecResult {
      return { status: 0, stdout: store, stderr: "" };
    },
    write(content: string): CronExecResult {
      store = content;
      return { status: 0, stdout: "", stderr: "" };
    },
    current: () => store,
    replace(content) {
      store = content;
    },
  };
}

const SYNC_TASK: SchedulerBinding = {
  id: "ping",
  logicalSource: { kind: "task", ref: "stash//tasks/ping" },
  cron: "*/15 * * * *",
  source: "akm.schedule",
  ordinal: 0,
  enabled: true,
  invocation: ["task", "run", "ping", "--scheduled"],
};

function cronBackendOptions(exec: CronExec) {
  return {
    exec,
    // A no-op writeFile is present (not just ensureDir) so this shared
    // default satisfies CronFs even for a caller that happens to trip the
    // long-invocation wrapper-script path — see cronBackendOptions callers
    // that need to actually INSPECT what was written, which build their own
    // richer fs mock instead of this default.
    fs: { ensureDir() {}, writeFile() {} },
    logDir: "/var/log/akm",
    akmArgv: ["/usr/local/bin/akm"],
    envPath: false as const,
  };
}

function cronContractDriver(): SchedulerBackendContractDriver {
  const exec = memoryExec();
  return {
    backend: CRON_BACKEND(cronBackendOptions(exec)),
    captureState: exec.current,
    rowText: (nativeId) => listBlocks(exec.current()).find((block) => block.id === nativeId)?.body,
    addForeignRow() {
      exec.replace(`${exec.current()}0 1 * * * /usr/bin/backup --nightly\n`);
      return () =>
        exec
          .current()
          .split("\n")
          .filter((line) => line.includes("/usr/bin/backup"));
    },
    addMalformedRow(nativeId) {
      exec.replace(
        `${exec.current()}# akm:task ${nativeId} BEGIN\n*/5 * * * * /usr/local/bin/akm task run ${nativeId}\n`,
      );
    },
  };
}

schedulerBackendConformance({ name: "cron", create: cronContractDriver });

describe("cron backend drift detection", () => {
  const opts = cronBackendOptions;
  // The cron backend's list() is synchronous, but the SchedulerBackend interface
  // types it as `… | Promise<…>`; resolve through the concrete array shape so
  // indexing stays type-safe.
  const listSync = (b: ReturnType<typeof CRON_BACKEND>): InstalledSchedulerBinding[] =>
    b.list() as InstalledSchedulerBinding[];

  test("list() returns a signature equal to expectedSignature for an installed task", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND(opts(exec));
    backend.install(SYNC_TASK);
    const listed = listSync(backend);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.id).toBe("ping");
    expect(listed[0]!.signature).toBe(backend.expectedSignature?.(SYNC_TASK));
    // No --bundle token → primary attribution (target omitted).
    expect(listed[0]!.target).toBeUndefined();
  });

  test("list() reads the log file a row writes to, from a direct row and from a spilled one", () => {
    const direct = CRON_BACKEND({ ...opts(memoryExec()), logDir: "/home/u/.cache/akm/tasks/logs" });
    direct.install(SYNC_TASK);
    expect(listSync(direct)[0]!.logFile).toBe("/home/u/.cache/akm/tasks/logs/ping.log");

    const files = new Map<string, string>();
    const spilled = CRON_BACKEND({
      ...opts(memoryExec()),
      logDir: "/home/u/.cache/akm/tasks/logs",
      fs: {
        ensureDir() {},
        writeFile: (file, content) => void files.set(file, content),
        readFile: (file) => files.get(file) ?? "",
      },
      akmArgv: [`/${"x".repeat(1100)}`],
    });
    spilled.install(SYNC_TASK);
    expect(listSync(spilled)[0]!.logFile).toBe("/home/u/.cache/akm/tasks/logs/ping.log");
  });

  test("list() attributes a target-installed entry, and its signature matches the target-aware expectation", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND(opts(exec));
    const targetBinding = targeted(SYNC_TASK, "work");
    backend.install(targetBinding);
    const listed = listSync(backend);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.target).toBe("work");
    expect(listed[0]!.signature).toBe(backend.expectedSignature?.(targetBinding));
    // The target-aware signature differs from the primary (no-target) one.
    expect(backend.expectedSignature?.(targetBinding)).not.toBe(backend.expectedSignature?.(SYNC_TASK));
  });

  test("a row in the id form differs from the ref form's signature, and a ref-form row is read with its id and bundle (A11, P11)", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND(opts(exec));
    const legacy = targeted(SYNC_TASK, "work");
    const current: SchedulerBinding = { ...legacy, invocation: ["run", "work//tasks/ping", "--scheduled"] };
    backend.install(legacy);
    const [idForm] = listSync(backend);
    expect(idForm!.signature).toBe(backend.expectedSignature?.(legacy));
    // A sync that compiles the ref form finds the installed row different, so it reports it updated.
    expect(idForm!.signature).not.toBe(backend.expectedSignature?.(current));

    backend.install(current);
    const [refForm] = listSync(backend);
    expect(refForm).toMatchObject({ id: "ping", target: "work", invocation: current.invocation });
    expect(refForm!.signature).toBe(backend.expectedSignature?.(current));
  });

  test("round-trips a nested logical id through a portable native marker", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND(opts(exec));
    const nested = {
      ...SYNC_TASK,
      id: "sub/deep/nightly",
      logicalSource: { kind: "task" as const, ref: "team//sub/deep/nightly" },
      invocation: ["task", "run", "sub/deep/nightly", "--bundle", "team", "--scheduled"],
    };

    backend.install(nested);

    expect(exec.current()).not.toContain("# akm:task sub/deep/nightly BEGIN");
    expect(listSync(backend)).toEqual([expect.objectContaining({ id: "sub/deep/nightly", target: "team" })]);
  });

  // 0.9 scheduler ABI respelling (S6): an entry whose invocation no longer
  // parses (the pre-rename `tasks run` spelling, or any other foreign
  // content between the markers) is an orphan of its marker id, not a hard
  // failure — `list()` omits it so `akmTasksSync` treats the id as "not
  // present" and reinstalls it from the task file.
  test("list() omits an entry whose invocation does not parse (the pre-rename `tasks run` spelling)", () => {
    const exec = memoryExec(
      [
        "# akm:task ping BEGIN",
        "*/15 * * * * /usr/local/bin/akm tasks run ping --scheduled >> /var/log/akm/ping.log 2>&1",
        "# akm:task ping END",
        "",
      ].join("\n"),
    );

    const backend = CRON_BACKEND(opts(exec));
    expect(backend.list()).toEqual([]);
  });

  test("expectedSignature changes when the schedule changes (drift is detectable)", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND(opts(exec));
    backend.install(SYNC_TASK);
    const installedSig = listSync(backend)[0]!.signature;
    const rescheduled: SchedulerBinding = { ...SYNC_TASK, cron: "45 */6 * * *" };
    expect(backend.expectedSignature?.(rescheduled)).not.toBe(installedSig);
  });

  test("expectedSignature changes when enabled flips", () => {
    const backend = CRON_BACKEND(opts(memoryExec()));
    const enabledSig = backend.expectedSignature?.({ ...SYNC_TASK, enabled: true });
    const disabledSig = backend.expectedSignature?.({ ...SYNC_TASK, enabled: false });
    expect(enabledSig).not.toBe(disabledSig);
  });

  test("signature is stable across reinstall when nothing changed", () => {
    const backend = CRON_BACKEND(opts(memoryExec()));
    backend.install(SYNC_TASK);
    const sig1 = listSync(backend)[0]!.signature;
    backend.install(SYNC_TASK);
    const sig2 = listSync(backend)[0]!.signature;
    expect(sig1).toBe(sig2);
    expect(sig1).toBe(backend.expectedSignature?.(SYNC_TASK));
  });

  test("signature remains stable with escaped percent, spaces, and apostrophes", () => {
    const exec = memoryExec();
    const backend = CRON_BACKEND({
      exec,
      fs: { ensureDir() {} },
      logDir: "/var/log/100% ready/akm's",
      akmArgv: ["/opt/100% ready/akm's bin"],
      envPath: "/opt/100% tools/bin:/usr/bin",
    });
    backend.install(SYNC_TASK);
    const sig1 = listSync(backend)[0]!.signature;
    backend.install(SYNC_TASK);
    const sig2 = listSync(backend)[0]!.signature;
    expect(sig1).toBe(sig2);
    expect(sig1).toBe(backend.expectedSignature?.(SYNC_TASK));
  });

  test("a failed crontab replacement restores the complete prior crontab", () => {
    let store = "0 1 * * * user-job\n";
    let failNextWrite = false;
    const writes: string[] = [];
    const exec: CronExec = {
      read: () => ({ status: 0, stdout: store, stderr: "" }),
      write(content) {
        writes.push(content);
        store = content;
        if (failNextWrite) {
          failNextWrite = false;
          return { status: 1, stdout: "", stderr: "injected write failure" };
        }
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const backend = CRON_BACKEND(opts(exec));
    backend.install(SYNC_TASK);
    const prior = store;
    failNextWrite = true;

    expect(() => backend.install({ ...SYNC_TASK, cron: "45 */6 * * *" })).toThrow("injected write failure");

    expect(writes).toHaveLength(3);
    expect(store).toBe(prior);
    expect(store).toContain("*/15 * * * *");
    expect(store).not.toContain("45 */6 * * *");
  });

  test("an unterminated block aborts uninstall without writing the crontab", () => {
    const malformed = "# akm:task ping BEGIN\n*/15 * * * * old-command\n0 1 * * * user-job\n";
    let writes = 0;
    const exec: CronExec = {
      read: () => ({ status: 0, stdout: malformed, stderr: "" }),
      write: () => {
        writes += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    };

    expect(() => CRON_BACKEND(opts(exec)).uninstall("ping")).toThrow("malformed akm task block");
    expect(writes).toBe(0);
  });

  test("log-directory creation failure aborts install before reading or writing crontab", () => {
    let reads = 0;
    let writes = 0;
    const exec: CronExec = {
      read: () => {
        reads += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
      write: () => {
        writes += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const backend = CRON_BACKEND({
      ...opts(exec),
      fs: {
        ensureDir() {
          throw new Error("injected log directory failure");
        },
      },
    });

    expect(() => backend.install(SYNC_TASK)).toThrow("injected log directory failure");
    expect(reads).toBe(0);
    expect(writes).toBe(0);
  });

  // #910: a supercronic-managed container (OpenPalm) has no real `crontab`
  // binary, so any nonzero exit from a fake/absent one must not be
  // misdiagnosed. Three shapes, one per case in the issue's fix:
  describe("crontab -l failures (#910)", () => {
    test("a genuinely missing binary (ENOENT) reports the binary is missing", () => {
      const exec: CronExec = {
        read: () => ({ status: 1, stdout: "", stderr: "", enoent: true }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(() => backend.list()).toThrow(/crontab.*binary was not found on PATH/i);
      try {
        backend.list();
        throw new Error("expected list() to throw");
      } catch (err) {
        const hint = (err as { hint?: () => string | undefined }).hint?.();
        expect(hint).toMatch(/install.*crontab.*binary|add one to PATH/i);
      }
    });

    test("a nonzero exit with empty stdout is an empty crontab, not an error (supercronic PATH shim, #910)", () => {
      // Models OpenPalm's `/tmp/openpalm-bin/crontab` shim: present on PATH,
      // spawns fine, but there is no real spool yet — exits nonzero with
      // nothing on stdout or stderr.
      const exec: CronExec = {
        read: () => ({ status: 1, stdout: "", stderr: "" }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(backend.list()).toEqual([]);
    });

    test("a nonzero exit with empty stdout but a real stderr message is an error, not an empty crontab", () => {
      // A refusal is not an empty crontab: cron said something, and that
      // something is what the operator needs to read.
      const exec: CronExec = {
        read: () => ({ status: 1, stdout: "", stderr: "crontab: you are not allowed to use this program\n" }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(() => backend.list()).toThrow(/not allowed to use this program/);
    });

    test("a nonzero exit with stderr saying 'no crontab' is an empty crontab (BSD wording)", () => {
      const exec: CronExec = {
        read: () => ({ status: 1, stdout: "", stderr: "no crontab for someone\n" }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(backend.list()).toEqual([]);
    });

    test("any other nonzero exit still errors, but never claims the binary is missing", () => {
      const exec: CronExec = {
        read: () => ({ status: 2, stdout: "permission denied\n", stderr: "crontab: permission denied\n" }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      let thrown: unknown;
      try {
        backend.list();
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeDefined();
      expect((thrown as Error).message).not.toMatch(/binary.*missing|was not found on PATH/i);
      const hint = (thrown as { hint?: () => string | undefined }).hint?.();
      expect(hint).not.toMatch(/install.*crontab.*binary|add one to PATH/i);
    });

    test("a spool permission refusal names the no-new-privileges cause, not a bare fopen error", () => {
      // What Debian's crontab prints when it runs without its setgid group (a no-new-privileges sandbox).
      const exec: CronExec = {
        read: () => ({
          status: 1,
          stdout: "",
          stderr: "crontabs/someone/: fopen: Permission denied\n",
          noNewPrivileges: true,
        }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(() => backend.list()).toThrow(/could not read the crontab spool \(permission denied\).*no-new-privileges/);
    });

    test("a spool permission refusal without no-new-privileges is reported as what crontab said", () => {
      const exec: CronExec = {
        read: () => ({ status: 1, stdout: "", stderr: "crontabs/someone/: fopen: Permission denied\n" }),
        write: () => ({ status: 0, stdout: "", stderr: "" }),
      };
      const backend = CRON_BACKEND(opts(exec));

      expect(() => backend.list()).toThrow(
        /^crontab -l failed \(exit 1\): crontabs\/someone\/: fopen: Permission denied/,
      );
      expect(() => backend.list()).not.toThrow(/no-new-privileges/);
    });
  });

  // A cron line over vixie-cron's real MAX_COMMAND
  // used to refuse the install outright. It now spills the invocation into a
  // short generated wrapper script under logDir and references THAT from the
  // crontab line instead — never truncates the command (which would execute
  // a partial, destructive one), and never simply warns-and-writes an
  // over-length line either.
  test("spills a too-long cron command into a wrapper script instead of refusing to install", () => {
    let reads = 0;
    let installedCrontab = "";
    const exec: CronExec = {
      read: () => {
        reads += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
      write: (content) => {
        installedCrontab = content;
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const written = new Map<string, string>();
    const backend = CRON_BACKEND({
      ...opts(exec),
      fs: {
        ensureDir() {},
        writeFile(file, content) {
          written.set(file, content);
        },
      },
      akmArgv: [`/${"x".repeat(1100)}`],
    });

    backend.install(SYNC_TASK);

    // The install completes (reads the crontab once, writes it back once)...
    expect(reads).toBe(1);
    expect(installedCrontab).not.toBe("");
    // ...by referencing a generated wrapper script via `sh <path>`, rather
    // than embedding the long invocation directly.
    expect(written.size).toBe(1);
    const [wrapperPath, wrapperContent] = [...written.entries()][0]!;
    expect(Buffer.byteLength(wrapperPath, "utf8")).toBeLessThan(200);
    expect(wrapperContent).toStartWith("#!/bin/sh\nexec ");
    expect(wrapperContent).not.toContain("--scheduler-context");
    expect(wrapperContent).toContain(`/${"x".repeat(1100)}`);
    expect(installedCrontab).toContain(`sh ${wrapperPath}`);
    expect(installedCrontab).not.toContain("x".repeat(1100));
    // #951: the wrapper-spill redirect truncates too, same as the direct line.
    expect(installedCrontab).toContain("> ");
    expect(installedCrontab).not.toContain(">>");
    for (const line of installedCrontab.split("\n")) {
      if (line.startsWith("#")) continue;
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(1000);
    }
  });

  test("a spilled invocation exports the row's environment in its wrapper script", () => {
    const written = new Map<string, string>();
    const backend = CRON_BACKEND({
      ...opts(memoryExec()),
      fs: {
        ensureDir() {},
        writeFile(file, content) {
          written.set(file, content);
        },
      },
      akmArgv: [`/${"x".repeat(1100)}`],
    });

    backend.install(SYNC_TASK, { environment: { AKM_BUNDLE_DIR: "/srv/akm stash" } });

    const [, wrapperContent] = [...written.entries()][0]!;
    expect(wrapperContent).toStartWith("#!/bin/sh\nexport AKM_BUNDLE_DIR='/srv/akm stash'\nexec ");
  });

  // A spilled row names its wrapper script, not akm: list() reads the script
  // to know which task the row runs, so a sync sees the row it already has.
  test("a spilled row is listed from its wrapper script, with the signature install renders", () => {
    const files = new Map<string, string>();
    const backend = CRON_BACKEND({
      ...opts(memoryExec()),
      fs: {
        ensureDir() {},
        writeFile(file, content) {
          files.set(file, content);
        },
        readFile(file) {
          const content = files.get(file);
          if (content === undefined) throw new Error(`ENOENT: ${file}`);
          return content;
        },
      },
      akmArgv: [`/${"x".repeat(1100)}`, "/opt/akm's cli.js"],
    });
    const binding = targeted(SYNC_TASK, "stash");
    const environment = { AKM_BUNDLE_DIR: "/srv/akm stash" };

    backend.install(binding, { environment });

    expect(listSync(backend)).toEqual([
      {
        id: "ping",
        nativeId: "ping",
        enabled: true,
        signature: backend.expectedSignature?.(binding, { environment }),
        target: "stash",
        binding: [`/${"x".repeat(1100)}`, "/opt/akm's cli.js"],
        environment,
        logFile: "/var/log/akm/ping.log",
        invocation: binding.invocation,
      },
    ]);
  });

  test("a spilled row 0.9.0 – 0.9.17-alpha.6 wrote is listed with the descriptor its script names", () => {
    const wrapper = "/var/log/akm/.akm-cron-wrapper-ping-0123456789abcdef.sh";
    const script = `#!/bin/sh\nexec /${"x".repeat(1100)} --scheduler-context /data/ctx.json task run ping --bundle stash --scheduled\n`;
    const backend = CRON_BACKEND({
      ...opts(
        memoryExec(
          `# akm:task ping BEGIN\n*/15 * * * * sh ${wrapper} > /var/log/akm/ping.log 2>&1\n# akm:task ping END\n`,
        ),
      ),
      fs: {
        ensureDir() {},
        readFile: (file) => {
          if (file !== wrapper) throw new Error(`ENOENT: ${file}`);
          return script;
        },
      },
    });

    expect(listSync(backend)).toEqual([
      expect.objectContaining({
        id: "ping",
        binding: [`/${"x".repeat(1100)}`],
        contextPath: "/data/ctx.json",
        invocation: ["task", "run", "ping", "--bundle", "stash", "--scheduled"],
      }),
    ]);
  });

  test("changing a too-long invocation changes the wrapper script's path (drift detection survives the spill)", () => {
    const written = new Map<string, string>();
    const fs = {
      ensureDir() {},
      writeFile(file: string, content: string) {
        written.set(file, content);
      },
    };
    const first = CRON_BACKEND({
      ...opts(memoryExec()),
      fs,
      akmArgv: [`/${"x".repeat(1100)}`],
    });
    first.install(SYNC_TASK);
    const firstPaths = new Set(written.keys());
    expect(firstPaths.size).toBe(1);

    const second = CRON_BACKEND({
      ...opts(memoryExec()),
      fs,
      akmArgv: [`/${"y".repeat(1100)}`],
    });
    second.install(SYNC_TASK);
    const secondPaths = [...written.keys()].filter((path) => !firstPaths.has(path));
    expect(secondPaths.length).toBe(1);
    expect(secondPaths[0]).not.toBe([...firstPaths][0]);
  });

  test("still refuses when even the wrapper-referencing line cannot fit (an absurdly long logDir)", () => {
    let reads = 0;
    let writes = 0;
    const exec: CronExec = {
      read: () => {
        reads += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
      write: () => {
        writes += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    };
    const backend = CRON_BACKEND({
      ...opts(exec),
      fs: { ensureDir() {}, writeFile() {} },
      logDir: `/${"d".repeat(1100)}`,
      akmArgv: [`/${"x".repeat(1100)}`],
    });

    expect(() => backend.install(SYNC_TASK)).toThrow("limited to 1000 bytes");
    expect(reads).toBe(0);
    expect(writes).toBe(0);
  });
});

describe("cron backend managed PATH header", () => {
  const withPath = (exec: CronExec, envPath: string | false) => CRON_BACKEND({ ...cronBackendOptions(exec), envPath });
  const pong: SchedulerBinding = {
    ...SYNC_TASK,
    id: "pong",
    logicalSource: { kind: "task", ref: "stash//tasks/pong" },
    invocation: ["task", "run", "pong", "--scheduled"],
  };

  test("install writes one deduplicated PATH= line directly above the first akm block and refreshes it on later writes", () => {
    const exec = memoryExec("0 1 * * * user-job\n");
    withPath(exec, "/first/bin:/usr/bin:/first/bin").install(SYNC_TASK);
    let lines = exec.current().split("\n");
    expect(lines.slice(0, 5)).toEqual([
      "0 1 * * * user-job",
      "# akm:env BEGIN",
      "PATH=/first/bin:/usr/bin",
      "# akm:env END",
      "# akm:task ping BEGIN",
    ]);

    withPath(exec, "/second/bin:/usr/bin").install(pong);
    lines = exec.current().split("\n");
    expect(lines.filter((line) => line.startsWith("PATH="))).toEqual(["PATH=/second/bin:/usr/bin"]);
    expect(lines.indexOf("# akm:env BEGIN")).toBe(1);
    expect(lines[4]).toBe("# akm:task ping BEGIN");
    expect(listBlocks(exec.current()).map((block) => block.id)).toEqual(["ping", "pong"]);
  });

  test("the header leaves with the last akm block and is never written when envPath is false", () => {
    const exec = memoryExec("0 1 * * * user-job\n");
    const backend = withPath(exec, "/first/bin:/usr/bin");
    backend.install(SYNC_TASK);
    backend.install(pong);
    backend.uninstall("ping");
    expect(exec.current()).toContain("PATH=/first/bin:/usr/bin");
    backend.uninstall("pong");
    expect(exec.current()).toBe("0 1 * * * user-job\n");

    withPath(exec, false).install(SYNC_TASK);
    expect(exec.current()).not.toContain("akm:env");
    expect(exec.current()).not.toContain("PATH=");
  });

  test("akm owns the section: a hand edit is replaced on the next write and a broken section is refused", () => {
    const exec = memoryExec();
    const backend = withPath(exec, "/first/bin:/usr/bin");
    backend.install(SYNC_TASK);
    exec.replace(exec.current().replace("PATH=/first/bin:/usr/bin", "PATH=/hand/edited"));
    backend.install(SYNC_TASK);
    expect(exec.current()).toContain("PATH=/first/bin:/usr/bin");
    expect(exec.current()).not.toContain("/hand/edited");

    exec.replace(exec.current().replace("# akm:env END\n", ""));
    expect(() => backend.install(SYNC_TASK)).toThrow("malformed akm environment section");
    expect(removeEnvBlock("no akm content\n")).toBe("no akm content\n");
    expect(upsertEnvBlock("0 1 * * * user-job\n", "/a:/b")).toBe("0 1 * * * user-job\n");
    expect(renderEnvBlock("/a:/b::/a")).toBe("# akm:env BEGIN\nPATH=/a:/b\n# akm:env END");
  });
});
