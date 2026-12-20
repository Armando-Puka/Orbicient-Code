import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import Plist from "plist";
import { layerFixture } from "./layerFixture.ts";
import { LayerError } from "./layer.ts";
import type { NightlyLabel } from "./nightly.ts";
import {
  type Launchctl,
  type Notify,
  type RunOptions,
  findCommand,
  installSchedule,
  modeAt,
  plainExec,
  removeSchedule,
  runScheduled,
  scheduleStatus,
  schedulePaths,
} from "./schedule.ts";
import type { Exec } from "./sync.ts";

/**
 * A stand-in for sync.ts: does what outcome.txt says (`<status> [holds or shipped commit]`), writes
 * its report, and prints the CLI's lines.
 */
const FAKE_SYNC = `import * as fs from "node:fs";
const [status, detail] = fs.readFileSync(new URL("../../outcome.txt", import.meta.url), "utf8").trim().split(" ");
const dir = process.env.HOME + "/dev-journal/orbicient-code/active/t3-strip-out/sync-reports";
fs.mkdirSync(dir, { recursive: true });
const report = dir + "/2026-12-19.md";
const leaked = Object.keys(process.env).filter((key) => /^(ORBICIENT|T3CODE)_/.test(key));
fs.appendFileSync(report, "## " + status + " run (" + process.argv.slice(2).join(" ") + ") leaked: " + (leaked.join(",") || "none") + "\\n");
const label = process.argv.includes("--full") ? "fully tested" : "quick-checked";
console.log("orbicient:sync " + status +
  (status === "held" ? ", holds: " + (detail ?? "new-address") : "") +
  (status === "shipped" ? " (" + label + "), commit: " + detail : ""));
console.log("report: " + report);
if (status === "failed") process.exitCode = 1;
`;

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

const scheduleFixture = Effect.fn("scheduleFixture")(function* () {
  const path = yield* Path.Path;
  const t = yield* layerFixture();
  const repo = path.join(t.root, "repo");
  const origin = path.join(t.root, "origin.git");
  const home = path.join(t.root, "home");
  yield* t.git(t.root, "init", "-q", "--bare", "-b", "main", origin);
  yield* t.git(t.root, "init", "-q", "-b", "main", repo);
  yield* t.git(repo, "remote", "add", "origin", origin);
  const ship = Effect.fn("scheduleFixture.ship")(function* (files: Record<string, string>) {
    for (const [file, body] of Object.entries(files)) yield* t.write(repo, file, body);
    yield* t.git(repo, "add", "-A");
    yield* t.git(repo, "commit", "-q", "-m", "ship");
    yield* t.git(repo, "push", "-q", "origin", "main:main");
  });
  yield* ship({
    "scripts/orbicient/schedule.ts": "// stand-in\n",
    "scripts/orbicient/sync.ts": FAKE_SYNC,
    "outcome.txt": "held\n",
    "pnpm-lock.yaml": "lockfileVersion: 1\n",
  });
  const launchctlCalls: string[][] = [];
  const launchctl: Launchctl = (args) =>
    Effect.sync(() => {
      launchctlCalls.push([...args]);
      return { ok: true, output: "" };
    });
  const options = {
    home,
    repo,
    uid: 501,
    nodeBin: "/opt/node26/bin/node",
    vpDir: "/opt/vite-plus/bin",
    launchctl,
  };
  /** Stubs for everything a run would post or build, so no test notifies or builds for real. */
  const harness = Effect.fn("scheduleFixture.harness")(function* (
    buildResult: "ok" | "fail" = "ok",
  ) {
    const fs = yield* FileSystem.FileSystem;
    const notes: Array<{ title: string; message: string }> = [];
    const builds: Array<{ commit: string; label: NightlyLabel }> = [];
    const installs: string[] = [];
    const notify: Notify = (title, message) =>
      Effect.sync(() => {
        notes.push({ title, message });
      });
    const exec: Exec = (dir, command, execOptions) =>
      command[0] === "vp"
        ? Effect.gen(function* () {
            installs.push(command.join(" "));
            yield* fs.makeDirectory(dir + "/node_modules", { recursive: true }).pipe(Effect.orDie);
            return { ok: true, output: "" };
          })
        : plainExec(dir, command, execOptions);
    const buildsDir = path.join(t.root, "upgrades");
    const nightly: NonNullable<RunOptions["buildNightly"]> = (commit, label) =>
      Effect.gen(function* () {
        builds.push({ commit, label });
        if (buildResult === "fail")
          return yield* new LayerError({
            message: "dist:desktop:artifact failed with exit code 1",
          });
        const dir = path.join(buildsDir, `Orbicient-Nightly-20261219.${builds.length}`);
        yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.orDie);
        yield* fs
          .writeFileString(
            path.join(dir, "nightly.json"),
            JSON.stringify({
              version: `0.0.1-nightly.20261219.${builds.length}`,
              commit,
              label,
              app: "Orbicient Code (Nightly).app",
            }),
          )
          .pipe(Effect.orDie);
      });
    const run: RunOptions = { home, exec, notify, buildNightly: nightly, buildsDir };
    return { notes, builds, installs, run };
  });
  const outcome = (text: string) => ship({ "outcome.txt": text + "\n" });
  return { t, repo, origin, home, ship, outcome, harness, launchctl, launchctlCalls, options };
});

const at = (day: number, hour: number) =>
  DateTime.makeZonedUnsafe(
    { year: 2026, month: 12, day, hour },
    { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
  );
const isoDay = (time: DateTime.DateTime) => DateTime.formatIso(time).slice(0, 10);

it.layer(NodeServices.layer)("schedule", (it) => {
  it.effect("the plist runs quick syncs at 04:00, 12:00 and 20:00 and the full run at 03:00", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      const paths = schedulePaths(f.home);
      yield* installSchedule(f.options);

      const job = Plist.parse(yield* fs.readFileString(paths.plist)) as Record<string, unknown>;
      expect(paths.plist).toBe(f.home + "/Library/LaunchAgents/com.orbicient.sync.plist");
      expect(job).toEqual({
        Label: "com.orbicient.sync",
        ProgramArguments: [
          "/opt/node26/bin/node",
          paths.checkout + "/scripts/orbicient/schedule.ts",
          "run",
        ],
        WorkingDirectory: paths.checkout,
        EnvironmentVariables: {
          HOME: f.home,
          PATH: "/opt/vite-plus/bin:/opt/node26/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        },
        StartCalendarInterval: [
          { Hour: 3, Minute: 0 },
          { Hour: 4, Minute: 0 },
          { Hour: 12, Minute: 0 },
          { Hour: 20, Minute: 0 },
        ],
        ProcessType: "Standard",
        StandardOutPath: paths.log,
        StandardErrorPath: paths.log,
      });
      expect(paths.checkout).toBe(f.home + "/Library/Application Support/Orbicient Sync/checkout");
      expect(yield* fs.exists(paths.checkout + "/scripts/orbicient/sync.ts")).toBe(true);

      const fullDoneToday = DateTime.add(at(19, 3), { minutes: 1 });
      expect(modeAt(at(19, 3), at(18, 3))).toBe("full");
      for (const hour of [4, 12, 20]) expect(modeAt(at(19, hour), fullDoneToday)).toBe("quick");

      expect(f.launchctlCalls).toEqual([
        ["bootout", "gui/501/com.orbicient.sync"],
        ["bootstrap", "gui/501", paths.plist],
      ]);
      yield* removeSchedule(f.options);
      expect(yield* fs.exists(paths.plist)).toBe(false);
      expect(f.launchctlCalls.at(-1)).toEqual(["bootout", "gui/501/com.orbicient.sync"]);
    }).pipe(Effect.scoped),
  );

  it.effect("the job's PATH holds the folder of the claude command install found", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* scheduleFixture();
      const bin = path.join(f.t.root, "claude-bin");
      yield* f.t.write(bin, "claude", "#!/bin/sh\n");
      yield* fs.chmod(path.join(bin, "claude"), 0o755);
      const found = yield* findCommand("claude", `${path.join(f.t.root, "empty")}:${bin}:/usr/bin`);
      expect(found).toBe(path.join(bin, "claude"));
      expect(yield* findCommand("claude", path.join(f.t.root, "empty"))).toBeUndefined();

      yield* installSchedule({ ...f.options, ...(found ? { claudeBin: found } : {}) });

      const job = Plist.parse(yield* fs.readFileString(schedulePaths(f.home).plist)) as {
        EnvironmentVariables: { PATH: string };
      };
      expect(job.EnvironmentVariables.PATH).toBe(
        `/opt/vite-plus/bin:/opt/node26/bin:${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("a run skipped during sleep runs once on wake, not several times", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const job = Plist.parse(yield* fs.readFileString(schedulePaths(f.home).plist)) as Record<
        string,
        unknown
      >;
      // One job whose missed calendar slots launchd coalesces into a single run on wake; anything
      // that starts it on its own (load, a fixed interval, a restart) would add runs.
      expect(Object.keys(job)).not.toContain("RunAtLoad");
      expect(Object.keys(job)).not.toContain("StartInterval");
      expect(Object.keys(job)).not.toContain("KeepAlive");
      expect(job["StartCalendarInterval"]).toHaveLength(4);

      // Asleep from 02:00 to 10:00: the 03:00 full run and the 04:00 quick run were both missed.
      const lastFull = at(18, 3);
      const wake = at(19, 10);
      expect(modeAt(wake, lastFull)).toBe("full");
      expect(modeAt(at(19, 12), wake)).toBe("quick");
      expect(modeAt(at(19, 20), wake)).toBe("quick");
      expect(modeAt(at(20, 1), wake)).toBe("quick");
      expect(modeAt(at(20, 3), wake)).toBe("full");
    }).pipe(Effect.scoped),
  );

  it.effect("a held or failed sync posts one notification and writes the report", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      const paths = schedulePaths(f.home);
      yield* installSchedule(f.options);
      vi.stubEnv("ORBICIENT_HOME", "/somewhere/else");
      vi.stubEnv("T3CODE_THREAD_ID", "thread-1");
      yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()));
      const { notes, installs, run } = yield* f.harness();
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 12)));

      const held = yield* runScheduled(run);
      expect(held.mode).toBe("full");
      expect(held.status).toBe("held");
      const report = held.reportPath ?? "";
      expect(report.endsWith("/sync-reports/2026-12-19.md")).toBe(true);
      expect(yield* fs.readFileString(report)).toBe("## held run (--full) leaked: none\n");
      expect(notes).toEqual([
        {
          title: "Orbicient sync",
          message: "Held (new-address). Report: sync-reports/2026-12-19.md",
        },
      ]);
      expect(installs).toEqual(["vp i --frozen-lockfile"]);

      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 20)));
      const shipped = yield* runScheduled(run);
      expect(shipped).toMatchObject({ mode: "quick", status: "shipped" });
      expect(notes).toHaveLength(1);
      expect(installs).toHaveLength(1);

      yield* fs.rename(f.origin, f.origin + ".gone");
      const failed = yield* runScheduled(run);
      expect(failed.status).toBe("failed");
      expect(failed.reportPath).toBe(`${paths.reportDir}/${isoDay(at(19, 20))}.md`);
      const text = yield* fs.readFileString(failed.reportPath ?? "");
      expect(text).toContain("failed, quick run");
      expect(text).toContain("The scheduled run could not update its checkout");
      expect(notes).toHaveLength(2);
      expect(notes[1]).toEqual({
        title: "Orbicient sync",
        message: `Failed. Report: sync-reports/${isoDay(at(19, 20))}.md`,
      });
    }).pipe(Effect.scoped),
  );
  it.effect("a shipped run builds a Nightly with the sync's label", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { notes, builds, run } = yield* f.harness();
      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 3)));

      const full = yield* runScheduled(run);
      expect(full).toMatchObject({
        mode: "full",
        status: "shipped",
        label: "fully tested",
        commit: COMMIT_A,
        nightly: "built",
      });
      expect(builds).toEqual([{ commit: COMMIT_A, label: "fully tested" }]);

      yield* f.outcome(`shipped ${COMMIT_B}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 4)));
      const quick = yield* runScheduled(run);
      expect(quick).toMatchObject({ mode: "quick", label: "quick-checked", nightly: "built" });
      expect(builds.at(-1)).toEqual({ commit: COMMIT_B, label: "quick-checked" });
      expect(notes).toEqual([]);
      expect(yield* fs.readFileString(quick.reportPath ?? "")).not.toContain("Nightly");
    }).pipe(Effect.scoped),
  );

  it.effect("an unchanged commit is not rebuilt unless its label goes up", () =>
    Effect.gen(function* () {
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { builds, run } = yield* f.harness();
      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 3)));
      yield* runScheduled(run);
      expect(builds).toEqual([{ commit: COMMIT_A, label: "fully tested" }]);

      // A quick-checked run of the same commit never takes its label down.
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 4)));
      expect(yield* runScheduled(run)).toMatchObject({ status: "shipped", nightly: "exists" });
      expect(builds).toHaveLength(1);

      yield* f.outcome(`shipped ${COMMIT_B}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 12)));
      yield* runScheduled(run);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 20)));
      expect(yield* runScheduled(run)).toMatchObject({ nightly: "exists" });
      expect(builds).toHaveLength(2);

      // The next day's full run of the same commit raises it to fully tested.
      yield* TestClock.setTime(DateTime.toEpochMillis(at(20, 3)));
      expect(yield* runScheduled(run)).toMatchObject({ mode: "full", nightly: "built" });
      expect(builds).toEqual([
        { commit: COMMIT_A, label: "fully tested" },
        { commit: COMMIT_B, label: "quick-checked" },
        { commit: COMMIT_B, label: "fully tested" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("a run asked for in full is the full run at any hour and builds fully tested", () =>
    Effect.gen(function* () {
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { builds, run } = yield* f.harness();
      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 3)));
      yield* runScheduled(run);
      yield* f.outcome(`shipped ${COMMIT_B}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 12)));

      const full = yield* runScheduled({ ...run, full: true });

      expect(full).toMatchObject({
        mode: "full",
        status: "shipped",
        label: "fully tested",
        nightly: "built",
      });
      expect(builds.at(-1)).toEqual({ commit: COMMIT_B, label: "fully tested" });
    }).pipe(Effect.scoped),
  );

  it.effect("a failed Nightly build notifies and leaves the sync shipped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { notes, builds, run } = yield* f.harness("fail");
      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 4)));
      yield* runScheduled(run);
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 12)));

      const shipped = yield* runScheduled(run);
      expect(shipped).toMatchObject({ status: "shipped", nightly: "failed" });
      const report = yield* fs.readFileString(shipped.reportPath ?? "");
      expect(report).toContain("### Nightly build failed");
      expect(report).toContain("dist:desktop:artifact failed with exit code 1");
      // Retried each run, but the same failure for the same commit is posted once.
      expect(builds).toHaveLength(2);
      expect(notes).toEqual([
        {
          title: "Orbicient sync",
          message: "Shipped, but the Nightly build failed. Report: sync-reports/2026-12-19.md",
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("a skipped run does not use up the day's full run", () =>
    Effect.gen(function* () {
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { notes, builds, run } = yield* f.harness();
      yield* f.outcome("skipped");
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 3)));
      expect(yield* runScheduled(run)).toMatchObject({ mode: "full", status: "skipped" });

      yield* f.outcome("held");
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 4)));
      expect(yield* runScheduled(run)).toMatchObject({ mode: "full", status: "held" });
      yield* TestClock.setTime(DateTime.toEpochMillis(at(19, 12)));
      expect(yield* runScheduled(run)).toMatchObject({ mode: "quick" });
      expect(notes).toHaveLength(1);
      expect(builds).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("repeated identical holds stay quiet; a changed hold or failure notifies", () =>
    Effect.gen(function* () {
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const { notes, run } = yield* f.harness();
      const runAt = (hour: number) =>
        TestClock.setTime(DateTime.toEpochMillis(at(19, hour))).pipe(
          Effect.andThen(runScheduled(run)),
        );
      yield* runAt(3);
      yield* runAt(4);
      expect(notes.map((note) => note.message)).toEqual([
        "Held (new-address). Report: sync-reports/2026-12-19.md",
      ]);

      yield* f.outcome("held new-library");
      yield* runAt(12);
      yield* f.outcome("failed");
      yield* runAt(13);
      yield* runAt(14);
      yield* f.outcome("skipped");
      yield* runAt(15);
      yield* f.outcome("failed");
      yield* runAt(16);
      yield* f.outcome(`shipped ${COMMIT_A}`);
      yield* runAt(17);
      yield* f.outcome("held new-library");
      yield* runAt(20);
      expect(notes.map((note) => note.message)).toEqual([
        "Held (new-address). Report: sync-reports/2026-12-19.md",
        "Held (new-library). Report: sync-reports/2026-12-19.md",
        "Failed. Report: sync-reports/2026-12-19.md",
        "Held (new-library). Report: sync-reports/2026-12-19.md",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("install and remove refuse while a sync holds the lock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const f = yield* scheduleFixture();
      const paths = schedulePaths(f.home);
      yield* installSchedule(f.options);
      const calls = f.launchctlCalls.length;
      const startedAt = DateTime.formatIso(yield* DateTime.now);
      yield* fs.makeDirectory(paths.lock.slice(0, paths.lock.lastIndexOf("/")), {
        recursive: true,
      });
      yield* fs.writeFileString(paths.lock, JSON.stringify({ pid: process.pid, startedAt }));

      const install = yield* installSchedule(f.options).pipe(Effect.flip);
      expect(install.message).toContain("A sync is running");
      const remove = yield* removeSchedule(f.options).pipe(Effect.flip);
      expect(remove.message).toContain("A sync is running");
      expect(f.launchctlCalls).toHaveLength(calls);
      expect(yield* fs.exists(paths.plist)).toBe(true);

      // A lock whose process is gone does not block.
      yield* fs.writeFileString(paths.lock, JSON.stringify({ pid: 2 ** 22 + 7, startedAt }));
      yield* removeSchedule(f.options);
      expect(yield* fs.exists(paths.plist)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("status shows the job's last exit status", () =>
    Effect.gen(function* () {
      const f = yield* scheduleFixture();
      yield* installSchedule(f.options);
      const launchctl: Launchctl = (args) =>
        Effect.succeed(
          args[0] === "print"
            ? { ok: true, output: "\tstate = not running\n\tlast exit code = 78: EX_CONFIG\n" }
            : { ok: true, output: "" },
        );
      const status = yield* scheduleStatus({ ...f.options, launchctl });
      expect(status).toContain("(loaded)");
      expect(status).toContain("last exit: 78: EX_CONFIG");

      const unloaded = yield* scheduleStatus({
        ...f.options,
        launchctl: () => Effect.succeed({ ok: false, output: "Could not find service" }),
      });
      expect(unloaded).toContain("(not loaded)");
      expect(unloaded).toContain("last exit: unknown");
    }).pipe(Effect.scoped),
  );
});
