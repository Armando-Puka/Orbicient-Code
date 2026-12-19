#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import Plist from "plist";
import { repoRoot } from "./candidate.ts";
import { LayerError, git, gitOk } from "./layer.ts";
import { type CommandResult, type Exec, type SyncResult, writeReport } from "./sync.ts";

export const LABEL = "com.orbicient.sync";
const FULL_HOUR = 3;
const QUICK_HOURS = [4, 12, 20];
const SHIPPING_REMOTE = "origin";
const SHIPPING_BRANCH = "main";
const SHIPPING_REF = `refs/remotes/${SHIPPING_REMOTE}/${SHIPPING_BRANCH}`;
const NOTIFY_TITLE = "Orbicient sync";
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/** What a scheduled run passes on to the processes it starts; everything else stays behind. */
const PLAIN_ENV_KEYS = ["HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "LANG", "SSH_AUTH_SOCK"];

const fail = (message: string) => Effect.fail(new LayerError({ message }));

export const schedulePaths = (home: string) => {
  const supportDir = `${home}/Library/Application Support/Orbicient Sync`;
  const reportDir = `${home}/dev-journal/orbicient-code/active/t3-strip-out/sync-reports`;
  return {
    plist: `${home}/Library/LaunchAgents/${LABEL}.plist`,
    supportDir,
    checkout: `${supportDir}/checkout`,
    lastFullRun: `${supportDir}/last-full-run`,
    reportDir,
    log: `${reportDir}/sync.log`,
  };
};

export type Launchctl = (
  args: ReadonlyArray<string>,
) => Effect.Effect<
  CommandResult,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
>;

export type Notify = (
  title: string,
  message: string,
) => Effect.Effect<void, never, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>;

/**
 * Spawns `command` in `dir` with exactly `options.env` (nothing inherited), copies its output to
 * this process's stdout for the log, and returns it.
 */
export const plainExec: Exec = (dir, command, options = {}) => {
  let output = "";
  const run = Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [name = "", ...args] = command;
      const handle = yield* spawner.spawn(
        ChildProcess.make(name, args, {
          cwd: dir,
          env: options.env ?? {},
          extendEnv: false,
          forceKillAfter: "5 seconds",
        }),
      );
      const [, exit] = yield* Effect.all(
        [
          Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
            Effect.sync(() => {
              output += chunk;
              process.stdout.write(chunk);
            }),
          ),
          handle.exitCode,
        ],
        { concurrency: 2 },
      );
      return { ok: exit === 0, output };
    }),
  );
  const { timeout } = options;
  return (
    timeout === undefined
      ? run
      : run.pipe(
          Effect.timeoutOrElse({
            duration: timeout,
            orElse: () =>
              Effect.sync(() => ({
                ok: false,
                output: `${output}\n(${command.join(" ")} ran longer than ${Duration.format(Duration.fromInputUnsafe(timeout))} and was stopped)`,
              })),
          }),
        )
  ).pipe(Effect.catch((error) => Effect.succeed({ ok: false, output: output + String(error) })));
};

const launchctlCommand: Launchctl = (args) =>
  plainExec("/", ["launchctl", ...args], { env: plainEnv(process.env) });

export const osascriptNotify: Notify = (title, message) =>
  plainExec(
    "/",
    [
      "osascript",
      "-e",
      "on run argv",
      "-e",
      "display notification (item 2 of argv) with title (item 1 of argv)",
      "-e",
      "end run",
      title,
      message,
    ],
    { env: plainEnv(process.env) },
  ).pipe(Effect.asVoid);

const plainEnv = (env: Record<string, string | undefined>) => {
  const plain: Record<string, string> = {};
  for (const key of PLAIN_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) plain[key] = value;
  }
  return plain;
};

/** The most recent `hour`:00 in `now`'s time zone at or before `now`. */
const lastSlot = (now: DateTime.Zoned, hour: number) => {
  const slot = DateTime.setParts(now, { hour, minute: 0, second: 0, millisecond: 0 });
  return DateTime.isGreaterThan(slot, now) ? DateTime.subtract(slot, { days: 1 }) : slot;
};

/**
 * A run is the day's full run when no full run has started since the latest 03:00, so a 03:00 slot
 * missed during sleep turns the run on wake into the full run, and later slots stay quick.
 */
export const modeAt = (
  now: DateTime.Zoned,
  lastFullRun: DateTime.DateTime | undefined,
): "full" | "quick" =>
  lastFullRun === undefined || DateTime.isLessThan(lastFullRun, lastSlot(now, FULL_HOUR))
    ? "full"
    : "quick";

export type ScheduleOptions = {
  home: string;
  /** The repository the sync checkout is a worktree of. */
  repo: string;
  uid: number;
  /** Node 26, which runs the job. */
  nodeBin: string;
  /** The folder holding Vite+'s `vp`. */
  vpDir: string;
  launchctl?: Launchctl;
};

/**
 * One job with every slot in one calendar list: launchd starts one job at a time and runs slots
 * missed during sleep once on wake. The job decides itself whether a run is the full one.
 */
export const syncJob = (options: ScheduleOptions) => {
  const paths = schedulePaths(options.home);
  const nodeDir = options.nodeBin.slice(0, options.nodeBin.lastIndexOf("/"));
  return {
    Label: LABEL,
    ProgramArguments: [options.nodeBin, `${paths.checkout}/scripts/orbicient/schedule.ts`, "run"],
    WorkingDirectory: paths.checkout,
    EnvironmentVariables: {
      HOME: options.home,
      PATH: [options.vpDir, nodeDir, ...SYSTEM_PATH].join(":"),
    },
    StartCalendarInterval: [FULL_HOUR, ...QUICK_HOURS].map((hour) => ({ Hour: hour, Minute: 0 })),
    // Unset, launchd throttles an agent's CPU and I/O, which would stretch the full suite.
    ProcessType: "Standard",
    StandardOutPath: paths.log,
    StandardErrorPath: paths.log,
  };
};

/** Makes the sync checkout, a detached worktree of `repo` at the shipping branch, if it is missing. */
const ensureCheckout = Effect.fn("schedule.ensureCheckout")(function* (
  repo: string,
  checkout: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(checkout))) {
    yield* gitOk(repo, ["fetch", "-q", "--no-tags", SHIPPING_REMOTE, SHIPPING_BRANCH]);
    yield* fs.makeDirectory(checkout.slice(0, checkout.lastIndexOf("/")), { recursive: true });
    yield* gitOk(repo, ["worktree", "add", "-q", "--detach", checkout, SHIPPING_REF]);
  }
  if (!(yield* fs.exists(`${checkout}/scripts/orbicient/schedule.ts`)))
    return yield* fail(
      `${SHIPPING_REMOTE}/${SHIPPING_BRANCH} has no scripts/orbicient/schedule.ts yet, so the job would have nothing to run. Ship the layer first.`,
    );
});

const writeAtomic = Effect.fn("schedule.writeAtomic")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  yield* fs.writeFileString(temp, text);
  yield* fs.rename(temp, file);
});

/** Makes the sync checkout, writes the job, and (re)loads it into launchd. */
export const installSchedule = Effect.fn("schedule.install")(function* (options: ScheduleOptions) {
  const fs = yield* FileSystem.FileSystem;
  const paths = schedulePaths(options.home);
  const launchctl = options.launchctl ?? launchctlCommand;
  yield* ensureCheckout(options.repo, paths.checkout);
  yield* fs.makeDirectory(paths.reportDir, { recursive: true });
  yield* writeAtomic(paths.plist, Plist.build(syncJob(options)));
  yield* launchctl(["bootout", `gui/${options.uid}/${LABEL}`]);
  const loaded = yield* launchctl(["bootstrap", `gui/${options.uid}`, paths.plist]);
  if (!loaded.ok) return yield* fail(`launchctl could not load ${paths.plist}: ${loaded.output}`);
  return paths;
});

/** Unloads the job and deletes its plist. The sync checkout stays; status says where. */
export const removeSchedule = Effect.fn("schedule.remove")(function* (
  options: Pick<ScheduleOptions, "home" | "uid" | "launchctl">,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = schedulePaths(options.home);
  const launchctl = options.launchctl ?? launchctlCommand;
  yield* launchctl(["bootout", `gui/${options.uid}/${LABEL}`]);
  yield* fs.remove(paths.plist, { force: true });
  return paths;
});

const readLastFullRun = Effect.fn("schedule.readLastFullRun")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) return undefined;
  return Option.getOrUndefined(DateTime.make((yield* fs.readFileString(file)).trim()));
});

export const scheduleStatus = Effect.fn("schedule.status")(function* (
  options: Pick<ScheduleOptions, "home" | "uid" | "launchctl">,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = schedulePaths(options.home);
  const launchctl = options.launchctl ?? launchctlCommand;
  const installed = yield* fs.exists(paths.plist);
  const loaded = (yield* launchctl(["print", `gui/${options.uid}/${LABEL}`])).ok;
  const head = (yield* fs.exists(paths.checkout))
    ? (yield* git(paths.checkout, ["log", "-1", "--format=%h %s"])).stdout.trim()
    : "";
  const lastFull = yield* readLastFullRun(paths.lastFullRun);
  return [
    `job: ${installed ? paths.plist : "not installed"}${installed ? (loaded ? " (loaded)" : " (not loaded)") : ""}`,
    `runs: full at 0${FULL_HOUR}:00, quick at ${QUICK_HOURS.map((hour) => `${String(hour).padStart(2, "0")}:00`).join(", ")}`,
    `sync checkout: ${head ? `${paths.checkout} at ${head}` : "none"}`,
    `last full run started: ${lastFull ? DateTime.formatIso(lastFull) : "never"}`,
    `reports: ${paths.reportDir}`,
    `log: ${paths.log}`,
  ].join("\n");
});

export type RunOptions = {
  home: string;
  exec?: Exec;
  notify?: Notify;
};

export type ScheduledRun = {
  mode: "full" | "quick";
  status: SyncResult["status"];
  holds: ReadonlyArray<string>;
  reportPath?: string;
};

/** Moves the checkout to the shipping branch's latest commit, installing only when the lockfile changed. */
const updateCheckout = Effect.fn("schedule.updateCheckout")(function* (
  checkout: string,
  exec: Exec,
  env: Record<string, string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const lockfile = (ref: string) =>
    git(checkout, ["rev-parse", "-q", "--verify", `${ref}:pnpm-lock.yaml`]).pipe(
      Effect.map((result) => result.stdout.trim()),
    );
  yield* gitOk(checkout, ["fetch", "-q", "--no-tags", SHIPPING_REMOTE, SHIPPING_BRANCH]);
  const before = yield* lockfile("HEAD");
  yield* gitOk(checkout, ["checkout", "-q", "--force", "--detach", SHIPPING_REF]);
  const after = yield* lockfile("HEAD");
  if (before === after && (yield* fs.exists(`${checkout}/node_modules`))) return;
  const install = yield* exec(checkout, ["vp", "i", "--frozen-lockfile"], {
    env,
    timeout: "20 minutes",
  });
  if (!install.ok)
    return yield* fail(
      `vp i failed:\n${install.output.trimEnd().split("\n").slice(-40).join("\n")}`,
    );
});

/** Reads the status, holds and report path from what `orbicient:sync` prints. */
const parseSyncOutput = (output: string) => {
  const status = /^orbicient:sync (shipped|held|failed|skipped)\b/m.exec(output)?.[1];
  const holds = /^orbicient:sync \w+.*, holds: (.+)$/m.exec(output)?.[1]?.split(", ") ?? [];
  const reportPath = /^report: (.+)$/m.exec(output)?.[1]?.trim();
  return status === "shipped" || status === "held" || status === "failed" || status === "skipped"
    ? { status, holds, reportPath }
    : undefined;
};

const notification = (run: ScheduledRun) => {
  const report = run.reportPath ? ` Report: ${run.reportPath.split("/").slice(-2).join("/")}` : "";
  return run.status === "held"
    ? `Held${run.holds.length > 0 ? ` (${run.holds.join(", ")})` : ""}.${report}`
    : `Failed.${report}`;
};

/**
 * What launchd runs: picks the mode, moves the sync checkout to the latest shipped commit, runs the
 * sync from it with a plain environment, and posts one notification when the sync held or failed.
 * A failure before the sync can report is written to the day's report by this run instead.
 */
export const runScheduled = Effect.fn("schedule.run")(function* (options: RunOptions) {
  const paths = schedulePaths(options.home);
  const exec = options.exec ?? plainExec;
  const notify = options.notify ?? osascriptNotify;
  const now = DateTime.setZone(yield* DateTime.now, DateTime.zoneMakeLocal());
  const time = DateTime.formatIso(now);
  const mode = modeAt(now, yield* readLastFullRun(paths.lastFullRun));
  const env = { ...plainEnv(process.env), HOME: options.home };
  yield* Console.log(`${time} scheduled ${mode} run`);

  const failedRun = Effect.fn("schedule.failedRun")(function* (message: string) {
    const reportPath = yield* writeReport(paths.reportDir, {
      mode,
      time,
      result: { status: "failed", t3Commit: "", holds: [] },
      incoming: [],
      checks: [],
      holds: [],
      error: message,
    });
    const run: ScheduledRun = { mode, status: "failed", holds: [], reportPath };
    return run;
  });

  const run = yield* Effect.gen(function* () {
    const updated = yield* updateCheckout(paths.checkout, exec, env).pipe(
      Effect.timeoutOrElse({
        duration: "30 minutes",
        orElse: () => fail("updating the checkout ran longer than 30 minutes"),
      }),
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    if (updated !== undefined)
      return yield* failedRun(`The scheduled run could not update its checkout: ${updated}`);
    if (mode === "full") yield* writeAtomic(paths.lastFullRun, time + "\n");
    const sync = yield* exec(
      paths.checkout,
      [process.execPath, "scripts/orbicient/sync.ts", ...(mode === "full" ? ["--full"] : [])],
      { env },
    );
    const parsed = parseSyncOutput(sync.output);
    const reportPath = parsed?.reportPath;
    if (!parsed || !reportPath)
      return yield* failedRun(
        `The sync ended without a report:\n${sync.output.trimEnd().split("\n").slice(-40).join("\n")}`,
      );
    const result: ScheduledRun = { mode, status: parsed.status, holds: parsed.holds, reportPath };
    return result;
  });

  if (run.status === "held" || run.status === "failed")
    yield* notify(NOTIFY_TITLE, notification(run));
  return run;
});

const nodeBinary = Effect.fn("schedule.nodeBinary")(function* () {
  const major = process.versions.node.split(".")[0];
  if (major !== "26")
    return yield* fail(`The job needs Node 26; this is Node ${process.versions.node}.`);
  return process.execPath;
});

const homeDir = Config.String("HOME").pipe(
  Effect.mapError(() => new LayerError({ message: "HOME is not set." })),
);
const uid = () => process.getuid?.() ?? 0;

const options = Effect.fn("schedule.options")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* homeDir;
  const vpDir = path.join(home, ".local/share/vite-plus/bin");
  if (!(yield* fs.exists(path.join(vpDir, "vp"))))
    return yield* fail(`Vite+ is not installed at ${vpDir}.`);
  const resolved: ScheduleOptions = {
    home,
    repo: yield* repoRoot(),
    uid: uid(),
    nodeBin: yield* nodeBinary(),
    vpDir,
  };
  return resolved;
});

const report = (name: string) => (error: unknown) =>
  Console.error(
    `orbicient:schedule ${name} failed: ` +
      (error instanceof Error ? error.message : String(error)),
  ).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1))));

const installCommand = Command.make("install", {}, () =>
  Effect.gen(function* () {
    const paths = yield* installSchedule(yield* options());
    yield* Console.log(
      `Installed ${paths.plist}.\nSyncs run from ${paths.checkout}: full at 03:00, quick at 04:00, 12:00 and 20:00.`,
    );
  }).pipe(Effect.catch(report("install"))),
).pipe(Command.withDescription("Write the launchd job, make the sync checkout, and load the job."));

const removeCommand = Command.make("remove", {}, () =>
  Effect.gen(function* () {
    const paths = yield* removeSchedule({ home: yield* homeDir, uid: uid() });
    yield* Console.log(
      `Removed ${paths.plist}. The sync checkout stays at ${paths.checkout}; delete it with: git worktree remove --force "${paths.checkout}"`,
    );
  }).pipe(Effect.catch(report("remove"))),
).pipe(Command.withDescription("Unload the launchd job and delete its plist."));

const statusCommand = Command.make("status", {}, () =>
  homeDir.pipe(
    Effect.flatMap((home) => scheduleStatus({ home, uid: uid() })),
    Effect.flatMap(Console.log),
    Effect.catch(report("status")),
  ),
).pipe(Command.withDescription("Show whether the job is installed and loaded, and where it runs."));

const runCommand = Command.make("run", {}, () =>
  homeDir.pipe(
    Effect.flatMap((home) => runScheduled({ home })),
    Effect.flatMap((run) =>
      Console.log(
        `orbicient:schedule ${run.mode} run ${run.status}${run.reportPath ? `\nreport: ${run.reportPath}` : ""}`,
      ),
    ),
    Effect.catch((error) =>
      report("run")(error).pipe(
        Effect.andThen(
          osascriptNotify(NOTIFY_TITLE, "The scheduled sync could not run. See sync.log."),
        ),
      ),
    ),
  ),
).pipe(Command.withDescription("What launchd runs: update the sync checkout, sync, and notify."));

const scheduleCommand = Command.make("orbicient-schedule").pipe(
  Command.withDescription("Run the Orbicient sync three times a day and the full run daily."),
  Command.withSubcommands([installCommand, removeCommand, statusCommand, runCommand]),
);

if (import.meta.main)
  Command.run(scheduleCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
