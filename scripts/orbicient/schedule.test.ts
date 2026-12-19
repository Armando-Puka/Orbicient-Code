import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import Plist from "plist";
import { layerFixture } from "./layerFixture.ts";
import {
  type Launchctl,
  type Notify,
  installSchedule,
  modeAt,
  plainExec,
  removeSchedule,
  runScheduled,
  schedulePaths,
} from "./schedule.ts";
import type { Exec } from "./sync.ts";

/** A stand-in for sync.ts: does what outcome.txt says, writes its report, prints the CLI's lines. */
const FAKE_SYNC = `import * as fs from "node:fs";
const status = fs.readFileSync(new URL("../../outcome.txt", import.meta.url), "utf8").trim();
const dir = process.env.HOME + "/dev-journal/orbicient-code/active/t3-strip-out/sync-reports";
fs.mkdirSync(dir, { recursive: true });
const report = dir + "/2026-12-19.md";
const leaked = Object.keys(process.env).filter((key) => /^(ORBICIENT|T3CODE)_/.test(key));
fs.appendFileSync(report, "## " + status + " run (" + process.argv.slice(2).join(" ") + ") leaked: " + (leaked.join(",") || "none") + "\\n");
console.log("orbicient:sync " + status + (status === "held" ? ", holds: new-address" : ""));
console.log("report: " + report);
if (status === "failed") process.exitCode = 1;
`;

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
  return { t, repo, origin, home, ship, launchctl, launchctlCalls, options };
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

      const notes: Array<{ title: string; message: string }> = [];
      const notify: Notify = (title, message) =>
        Effect.sync(() => {
          notes.push({ title, message });
        });
      const installs: string[] = [];
      const exec: Exec = (dir, command, options) =>
        command[0] === "vp"
          ? Effect.gen(function* () {
              installs.push(command.join(" "));
              yield* fs
                .makeDirectory(dir + "/node_modules", { recursive: true })
                .pipe(Effect.orDie);
              return { ok: true, output: "" };
            })
          : plainExec(dir, command, options);
      const run = { home: f.home, exec, notify };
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

      yield* f.ship({ "outcome.txt": "shipped\n" });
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
});
