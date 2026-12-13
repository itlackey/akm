#!/usr/bin/env bash
#
# Integration-test runner: shards tests/integration across separate OS
# processes (min(nproc, 8) concurrent `bun test` processes), same rationale
# as scripts/test-unit.sh (see its header for why neither `--isolate` nor
# `--parallel` is ever passed). Serial single-process runs cost ~9.5 min of
# wall clock for ~570s of test time; sharding cuts that to roughly the
# slowest shard.
#
# Sharding is done by EXPLICIT file lists, NOT bun's `--shard`:
# on bun 1.3.x that flag only slices when the positional path is the test
# root (`./tests`, where it slices at the TEST level); with a subdirectory
# positional like `./tests/integration` it is SILENTLY IGNORED and every
# process runs the full suite concurrently — 4x the work plus same-file
# collisions on fixture paths. File-granular lists also guarantee each test
# file runs in exactly one process. The lists are balanced by each file's
# recorded duration (tests/integration/.timings.json, longest first to the
# least-loaded shard; see scripts/integration-timings.ts), so the shards end
# close together instead of one running far past the rest.
#
# Per-process isolation here is STRICTLY STRONGER than the previous
# single-process run (files no longer share process.env or module state with
# every sibling), and cross-file isolation is already enforced by
# the test preload (tests/_preload.ts).
#
# Usage:  scripts/test-integration.sh            # auto shards (min(nproc, 8))
#         TEST_SHARDS=4 scripts/test-integration.sh
#         TEST_INTEGRATION_LOGDIR=<dir> scripts/test-integration.sh   # logs and junit kept in <dir>
#         TEST_SHARDS=4 TEST_SHARD_RANGE=1-2 scripts/test-integration.sh   # run only shards 1 and 2 of 4
#
# TEST_SHARD_RANGE=<first>-<last> runs only those shards of the TEST_SHARDS plan, so two jobs (CI's `integration`
# matrix) can split one plan: ranges that partition 1..TEST_SHARDS run every file exactly once between them. The
# coverage line then counts the files of the range.
set -uo pipefail
# Git exports its repository-local variables to hooks (GIT_INDEX_FILE; GIT_DIR in a linked worktree, where rebase --exec exports it too); git in a test would then act on that repository.
unset $(git rev-parse --local-env-vars)

cores="$(nproc 2>/dev/null || echo 4)"
N="${TEST_SHARDS:-$cores}"
[ "$N" -gt 8 ] && N=8
[ "$N" -lt 1 ] && N=1

bun run sweep:tmp >/dev/null 2>&1 || true

# Deterministic file list; sort so every machine shards identically. The
# reference-compatibility corpus is not part of this run (it is a local gate for
# the adapter refactor, run directly: `bun test tests/integration/reference-compat.test.ts`).
mapfile -t files < <(find tests/integration -name '*.test.ts' ! -name 'reference-compat.test.ts' | sort)
total="${#files[@]}"

if [ "$total" -eq 0 ]; then
  echo "── integration: no test files found under tests/integration" >&2
  exit 1
fi
[ "$N" -gt "$total" ] && N="$total"

# Shard logs live in an announced directory (not anonymous mktemp files) so a
# hung or long run can be watched live: `tail -f <dir>/shard-*.log`. Each shard
# also writes a junit report (shard-N.xml: per-file and per-test times, the
# input of `bun scripts/integration-timings.ts update`) and its file list
# (shard-N.files). A directory named by TEST_INTEGRATION_LOGDIR (CI names one,
# and uploads it) is always kept; otherwise the directory is a fresh one under
# $TMPDIR, kept on failure for diagnosis and removed on success.
if [ -n "${TEST_INTEGRATION_LOGDIR:-}" ]; then
  logdir="$TEST_INTEGRATION_LOGDIR"
  mkdir -p "$logdir"
  rm -f "$logdir"/shard-*.xml "$logdir"/shard-*.files "$logdir"/shard-*.log  # a reused directory keeps no earlier run's reports
else
  logdir="$(mktemp -d "${TMPDIR:-/tmp}/akm-integration-shards.XXXXXX")"
fi
echo "── integration: ${N} shards over ${total} files; live logs: ${logdir}/shard-N.log"

first=1
last="$N"
if [ -n "${TEST_SHARD_RANGE:-}" ]; then
  if ! [[ "$TEST_SHARD_RANGE" =~ ^([0-9]+)-([0-9]+)$ ]]; then
    echo "── integration: TEST_SHARD_RANGE must look like 1-2, not '${TEST_SHARD_RANGE}'" >&2
    exit 1
  fi
  first="${BASH_REMATCH[1]}"
  last="${BASH_REMATCH[2]}"
  if [ "$first" -lt 1 ] || [ "$first" -gt "$last" ] || [ "$last" -gt "$N" ]; then
    echo "── integration: TEST_SHARD_RANGE ${TEST_SHARD_RANGE} is outside the ${N} shards" >&2
    exit 1
  fi
  echo "── integration: running shards ${first}-${last} of ${N}"
fi

if ! plan="$(bun scripts/integration-timings.ts plan "$N" "${files[@]}")"; then
  echo "── integration: could not plan the shards" >&2
  exit 1
fi

# A shard's own --timeout=120000 catches a slow TEST, not a stuck PROCESS —
# e.g. a child process a test spawned that never exits. That is exactly how
# the alpha.9 release was lost: one shard hung with no ceiling on `wait`
# below, was killed at the 20-minute CI job timeout, and GitHub kept no
# logs. On CI's 4-core runners the slowest round-robin shard took 7-10 min
# (Nov 2026; 600s killed healthy shards), and everything else in the `check`
# job takes about a minute, so 900s sits above the norm and still leaves the
# 20-minute job time for this script to notice, kill, and report before
# GitHub does.
shard_timeout_secs=900

# `setsid` (util-linux) isn't on macOS by default. When it's present, a
# shard runs in its own process group and a hang is killed by group (below).
# Otherwise, fall back to killing the shard's own pid plus its direct
# children (`pkill -P`) — the deadline and log-tail message are the
# same either way.
has_setsid=false
command -v setsid >/dev/null 2>&1 && has_setsid=true

declare -a pids tmps
expected=0
for k in $(seq $((first - 1)) $((last - 1))); do
  awk -v k="$((k + 1))" '$1 == k { print $2 }' <<<"$plan" >"${logdir}/shard-$((k + 1)).files"
  mapfile -t slice <"${logdir}/shard-$((k + 1)).files"
  expected=$((expected + ${#slice[@]}))
  t="${logdir}/shard-$((k + 1)).log"
  junit=(--reporter=junit --reporter-outfile="${logdir}/shard-$((k + 1)).xml")
  tmps+=("$t")
  runtime_home="${logdir}/runtime-home-$((k + 1))"
  mkdir -p "$runtime_home"
  # 120s per-test (vs 30s serial): under N-way process contention a heavy test
  # can legitimately run 3-4x its solo duration; the timeout exists to catch
  # HANGS, not to police performance, and 30s flaked real passes under load.
  if $has_setsid; then
    # `exec setsid` gives this shard its own process group (pgid == its pid,
    # distinct from every sibling shard's), so the timeout below can kill it
    # — and anything it spawned — without touching the others.
    ( exec setsid env HOME="$runtime_home" bun test --timeout=120000 "${junit[@]}" "${slice[@]}" >"$t" 2>&1 ) &
  else
    ( HOME="$runtime_home" bun test --timeout=120000 "${junit[@]}" "${slice[@]}" >"$t" 2>&1 ) &
  fi
  pids+=($!)
done

# A shard still alive at the deadline is a hang: kill its whole process
# group (TERM, then KILL after a short grace period) and print its log tail
# — the last test file header shows where it hung — before falling through
# to the ordinary wait loop below, which then reaps it immediately.
deadline=$(( $(date +%s) + shard_timeout_secs ))
alive=("${pids[@]}")
while [ "${#alive[@]}" -gt 0 ] && [ "$(date +%s)" -lt "$deadline" ]; do
  next=()
  for p in "${alive[@]}"; do
    kill -0 "$p" 2>/dev/null && next+=("$p")
  done
  alive=("${next[@]}")
  [ "${#alive[@]}" -gt 0 ] && sleep 1
done
for idx in "${!pids[@]}"; do
  p="${pids[$idx]}"
  kill -0 "$p" 2>/dev/null || continue
  t="${tmps[$idx]}"
  echo "── integration: shard $((idx + 1)) (pid ${p}) exceeded ${shard_timeout_secs}s — killing its process group (HANG)" >&2
  if $has_setsid; then
    kill -TERM -"$p" 2>/dev/null || true
    sleep 2
    kill -KILL -"$p" 2>/dev/null || true
  else
    pkill -TERM -P "$p" 2>/dev/null || true
    kill -TERM "$p" 2>/dev/null || true
    sleep 2
    pkill -KILL -P "$p" 2>/dev/null || true
    kill -KILL "$p" 2>/dev/null || true
  fi
  echo "── shard $((idx + 1)) log tail (last 80 lines, TIMED OUT): ${t} ──"
  tail -80 "$t"
done

# Wait for every shard; a non-zero shard exit fails the run.
rc=0
for p in "${pids[@]}"; do
  wait "$p" || rc=1
done

# Aggregate and surface results.
pass=0 fail=0 skip=0 filecount=0
for t in "${tmps[@]}"; do
  p="$(grep -oE '[0-9]+ pass' "$t" | tail -1 | grep -oE '[0-9]+' || true)"
  f="$(grep -oE '[0-9]+ fail' "$t" | tail -1 | grep -oE '[0-9]+' || true)"
  s="$(grep -oE '[0-9]+ skip' "$t" | tail -1 | grep -oE '[0-9]+' || true)"
  c="$(grep -oE 'across [0-9]+ files' "$t" | tail -1 | grep -oE '[0-9]+' || true)"
  pass=$((pass + ${p:-0}))
  fail=$((fail + ${f:-0}))
  skip=$((skip + ${s:-0}))
  filecount=$((filecount + ${c:-0}))
  # Surface any real failures from this shard — summary lines first, then the
  # full tail so assertion diffs survive aggregation (a flake with no diff is
  # undiagnosable).
  if [ "${f:-0}" != "0" ] || ! grep -qE '[0-9]+ pass' "$t"; then
    grep -E "\(fail\)|^error:|panic" "$t" | head -10 || true
    # Every failure's output, wherever it sits in the log: bun prints it just
    # before the `(fail)` line, which the tail alone misses in a long shard.
    # A thrown named error prints as `UsageError: ...`, not `error:`, so the
    # context is taken from the `(fail)` line (see scripts/test-unit.sh).
    echo "── failure details: ${t} ──"
    grep -n -B60 -E "^\(fail\)|panic" "$t" | head -400 || true
    echo "── shard log tail (last 80 lines): ${t} ──"
    tail -80 "$t"
  fi
done

echo "── integration: ${pass} pass / ${skip} skip / ${fail} fail across $((last - first + 1)) process-shards (${filecount}/${expected} files of ${total})"
if [ "$rc" -ne 0 ] || [ "$fail" -ne 0 ] || [ "$filecount" -ne "$expected" ]; then
  echo "── integration: shard logs kept for diagnosis: ${logdir}"
  exit 1
fi
if [ -n "${TEST_INTEGRATION_LOGDIR:-}" ]; then
  rm -rf "$logdir"/runtime-home-*
else
  rm -rf "$logdir"
fi
exit 0
