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
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import Plist from "plist";
import { repoRoot } from "./candidate.ts";
import { LayerError, git, gitOk } from "./layer.ts";
import { type NightlyLabel, buildNightly, listNightlies, upgradesRoot } from "./nightly.ts";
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
// sync.ts takes over a lock this old, so it no longer means a sync is running.
const LOCK_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const LABEL_RANK: Record<NightlyLabel, number> = { "quick-checked": 0, "fully tested": 1 };

const fail = (message: string) => Effect.fail(new LayerError({ message }));

export const schedulePaths = (home: string) => {
  const supportDir = `${home}/Library/Application Support/Orbicient Sync`;
  const reportDir = `${home}/dev-journal/orbicient-code/active/t3-strip-out/sync-reports`;
  return {
    plist: `${home}/Library/LaunchAgents/${LABEL}.plist`,
    supportDir,
    checkout: `${supportDir}/checkout`,
    lastFullRun: `${supportDir}/last-full-run`,
    /** What the last run that said anything ended with, so a repeat is not posted again. */
    lastOutcome: `${supportDir}/last-outcome`,
    /** The lock the sync takes in the sync checkout (its default state folder). */
    lock: `${supportDir}/checkout/.orbicient-dev/sync/sync.lock`,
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
  /** The repair agent's `claude` command, when the installing shell has one; without it agent repairs are off. */
  claudeBin?: string;
  launchctl?: Launchctl;
};

/** The first `name` on `searchPath` (a PATH value), as a shell would find it, or undefined. */
export const findCommand = Effect.fn("schedule.findCommand")(function* (
  name: string,
  searchPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const dir of searchPath.split(":").filter(Boolean)) {
    const file = `${dir}/${name}`;
    const stat = yield* fs.stat(file).pipe(Effect.option);
    if (Option.isSome(stat) && stat.value.type === "File" && (stat.value.mode & 0o111) !== 0)
      return file;
  }
  return undefined;
});

/**
 * One job with every slot in one calendar list: launchd starts one job at a time and runs slots
 * missed during sleep once on wake. The job decides itself whether a run is the full one.
 */
export const syncJob = (options: ScheduleOptions) => {
  const paths = schedulePaths(options.home);
  const dirOf = (file: string) => file.slice(0, file.lastIndexOf("/"));
  const claudeDir = options.claudeBin ? [dirOf(options.claudeBin)] : [];
  return {
    Label: LABEL,
    ProgramArguments: [options.nodeBin, `${paths.checkout}/scripts/orbicient/schedule.ts`, "run"],
    WorkingDirectory: paths.checkout,
    EnvironmentVariables: {
      HOME: options.home,
      PATH: [options.vpDir, dirOf(options.nodeBin), ...claudeDir, ...SYSTEM_PATH].join(":"),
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

const LockJson = Schema.fromJsonString(
  Schema.Struct({ pid: Schema.Number, startedAt: Schema.String }),
);

/** Signal 0 sends nothing; it only asks whether the process exists. */
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Fails while a sync holds the lock: booting the job out would stop that sync mid-run and leave
 * its lock behind.
 */
const refuseWhileSyncing = Effect.fn("schedule.refuseWhileSyncing")(function* (
  lockFile: string,
  action: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const holder = yield* fs
    .readFileString(lockFile)
    .pipe(Effect.flatMap(Schema.decodeEffect(LockJson)), Effect.option);
  if (Option.isNone(holder)) return;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const { pid, startedAt } = holder.value;
  if (isAlive(pid) && now - Date.parse(startedAt) < LOCK_MAX_AGE_MS)
    return yield* fail(
      `A sync is running (process ${pid}, started ${startedAt}). ${action} after it ends, so it is not stopped halfway.`,
    );
});

/** Makes the sync checkout, writes the job, and (re)loads it into launchd. */
export const installSchedule = Effect.fn("schedule.install")(function* (options: ScheduleOptions) {
  const fs = yield* FileSystem.FileSystem;
  const paths = schedulePaths(options.home);
  const launchctl = options.launchctl ?? launchctlCommand;
  yield* refuseWhileSyncing(paths.lock, "Install");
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
  yield* refuseWhileSyncing(paths.lock, "Remove the schedule");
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
  const printed = yield* launchctl(["print", `gui/${options.uid}/${LABEL}`]);
  const loaded = printed.ok;
  const lastExit = loaded ? /last exit code = (.+)/.exec(printed.output)?.[1]?.trim() : undefined;
  const head = (yield* fs.exists(paths.checkout))
    ? (yield* git(paths.checkout, ["log", "-1", "--format=%h %s"])).stdout.trim()
    : "";
  const lastFull = yield* readLastFullRun(paths.lastFullRun);
  return [
    `job: ${installed ? paths.plist : "not installed"}${installed ? (loaded ? " (loaded)" : " (not loaded)") : ""}`,
    `last exit: ${lastExit ?? "unknown"}`,
    `runs: full at 0${FULL_HOUR}:00, quick at ${QUICK_HOURS.map((hour) => `${String(hour).padStart(2, "0")}:00`).join(", ")}`,
    `sync checkout: ${head ? `${paths.checkout} at ${head}` : "none"}`,
    `last full run started: ${lastFull ? DateTime.formatIso(lastFull) : "never"}`,
    `reports: ${paths.reportDir}`,
    `log: ${paths.log}`,
  ].join("\n");
});

export type RunOptions = {
  home: string;
  /** Run the full sync whatever the hour, as the owner does to get a fully tested Nightly. */
  full?: boolean;
  exec?: Exec;
  notify?: Notify;
  /** Builds the Nightly of a shipped commit; defaults to `buildNightly` from the sync checkout. */
  buildNightly?: (
    commit: string,
    label: NightlyLabel,
  ) => Effect.Effect<
    unknown,
    { readonly message: string },
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >;
  /** Where Nightly builds live; defaults to the upgrades folder. */
  buildsDir?: string;
};

export type ScheduledRun = {
  mode: "full" | "quick";
  status: SyncResult["status"];
  holds: ReadonlyArray<string>;
  reportPath?: string;
  label?: NightlyLabel;
  commit?: string;
  /** After a shipped run: whether a Nightly was built, one at least as good existed, or the build failed. */
  nightly?: "built" | "exists" | "failed";
  /** What went wrong, for a `failed` run; repeats of the same kind are not posted again. */
  failure?: "checkout" | "no-report" | "sync";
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

/** Reads the status, label, shipped commit, holds and report path from what `orbicient:sync` prints. */
const parseSyncOutput = (output: string) => {
  const line = /^orbicient:sync (shipped|held|failed|skipped)\b.*$/m.exec(output);
  const status = line?.[1];
  const summary = line?.[0] ?? "";
  const holds = /, holds: (.+)$/.exec(summary)?.[1]?.split(", ") ?? [];
  const label = /\((quick-checked|fully tested)\)/.exec(summary)?.[1];
  const commit = /, commit: ([0-9a-f]{7,40})\b/.exec(summary)?.[1];
  const reportPath = /^report: (.+)$/m.exec(output)?.[1]?.trim();
  return status === "shipped" || status === "held" || status === "failed" || status === "skipped"
    ? ({
        status,
        holds,
        reportPath,
        label: label === "quick-checked" || label === "fully tested" ? label : undefined,
        commit,
      } as const)
    : undefined;
};

/** What a run ended with, for telling a new problem from a repeat; a skipped run says nothing. */
const outcomeKey = (run: ScheduledRun) => {
  if (run.status === "held") return `held: ${[...run.holds].sort().join(", ")}`;
  if (run.status === "failed") return `failed: ${run.failure ?? "sync"}`;
  if (run.status === "shipped")
    return run.nightly === "failed" ? `nightly failed: ${run.commit ?? ""}` : "shipped";
  return undefined;
};

const notification = (run: ScheduledRun) => {
  const report = run.reportPath ? ` Report: ${run.reportPath.split("/").slice(-2).join("/")}` : "";
  if (run.status === "held")
    return `Held${run.holds.length > 0 ? ` (${run.holds.join(", ")})` : ""}.${report}`;
  if (run.status === "failed") return `Failed.${report}`;
  if (run.nightly === "failed") return `Shipped, but the Nightly build failed.${report}`;
  return undefined;
};

/**
 * Builds the Nightly of a shipped commit unless one with the same or a better label exists, so a
 * label never goes down and an unchanged commit is not rebuilt. A failure is written to the report.
 */
const nightlyAfterShip = Effect.fn("schedule.nightlyAfterShip")(function* (
  run: ScheduledRun,
  build: NonNullable<RunOptions["buildNightly"]>,
  buildsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const { commit, label } = run;
  const failure =
    commit && label
      ? yield* Effect.gen(function* () {
          const existing = (yield* listNightlies(buildsDir)).filter((record) =>
            record.commit.startsWith(commit),
          );
          if (existing.some((record) => LABEL_RANK[record.label] >= LABEL_RANK[label]))
            return "exists" as const;
          yield* Console.log(`building the ${label} Nightly of ${commit}`);
          yield* build(commit, label);
          return undefined;
        }).pipe(Effect.catch((error) => Effect.succeed(error.message)))
      : "The sync did not print the shipped commit and its label.";
  if (failure === "exists") return "exists" as const;
  if (failure === undefined) return "built" as const;
  if (run.reportPath) {
    const existing = (yield* fs.exists(run.reportPath))
      ? yield* fs.readFileString(run.reportPath)
      : "";
    const tail = failure.trimEnd().split("\n").slice(-40).join("\n");
    yield* writeAtomic(
      run.reportPath,
      `${existing}\n### Nightly build failed\n\nThe sync shipped ${commit ? "`" + commit.slice(0, 10) + "`" : "a commit"}${label ? ` (${label})` : ""}, but its Nightly was not built. Build it by hand: \`vp run orbicient:nightly -- <commit> --label …\`.\n\n\`\`\`\n${tail}\n\`\`\`\n`,
    );
  }
  return "failed" as const;
});

/**
 * What launchd runs: picks the mode, moves the sync checkout to the latest shipped commit, runs the
 * sync from it with a plain environment, and posts one notification when the sync held or failed.
 * A failure before the sync can report is written to the day's report by this run instead.
 */
export const runScheduled = Effect.fn("schedule.run")(function* (options: RunOptions) {
  const paths = schedulePaths(options.home);
  const exec = options.exec ?? plainExec;
  const notify = options.notify ?? osascriptNotify;
  const build =
    options.buildNightly ??
    ((commit: string, label: NightlyLabel) =>
      buildNightly(commit, label, { repo: paths.checkout }));
  const now = DateTime.setZone(yield* DateTime.now, DateTime.zoneMakeLocal());
  const time = DateTime.formatIso(now);
  const mode = options.full ? "full" : modeAt(now, yield* readLastFullRun(paths.lastFullRun));
  const env = { ...plainEnv(process.env), HOME: options.home };
  yield* Console.log(`${time} scheduled ${mode} run`);

  const failedRun = Effect.fn("schedule.failedRun")(function* (
    failure: "checkout" | "no-report",
    message: string,
  ) {
    const reportPath = yield* writeReport(paths.reportDir, {
      mode,
      time,
      result: { status: "failed", t3Commit: "", holds: [] },
      incoming: [],
      checks: [],
      holds: [],
      error: message,
    });
    const run: ScheduledRun = { mode, status: "failed", holds: [], reportPath, failure };
    return run;
  });

  const syncOnce = Effect.fn("schedule.syncOnce")(function* () {
    const updated = yield* updateCheckout(paths.checkout, exec, env).pipe(
      Effect.timeoutOrElse({
        duration: "30 minutes",
        orElse: () => fail("updating the checkout ran longer than 30 minutes"),
      }),
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    if (updated !== undefined)
      return yield* failedRun(
        "checkout",
        `The scheduled run could not update its checkout: ${updated}`,
      );
    const sync = yield* exec(
      paths.checkout,
      [process.execPath, "scripts/orbicient/sync.ts", ...(mode === "full" ? ["--full"] : [])],
      { env },
    );
    const parsed = parseSyncOutput(sync.output);
    // A full run that held or failed still counts, so it is not retried at every later slot.
    if (mode === "full" && parsed?.status !== "skipped")
      yield* writeAtomic(paths.lastFullRun, time + "\n");
    const reportPath = parsed?.reportPath;
    if (!parsed || !reportPath)
      return yield* failedRun(
        "no-report",
        `The sync ended without a report:\n${sync.output.trimEnd().split("\n").slice(-40).join("\n")}`,
      );
    const result: ScheduledRun = {
      mode,
      status: parsed.status,
      holds: parsed.holds,
      reportPath,
      ...(parsed.label ? { label: parsed.label } : {}),
      ...(parsed.commit ? { commit: parsed.commit } : {}),
    };
    if (result.status === "shipped")
      result.nightly = yield* nightlyAfterShip(
        result,
        build,
        options.buildsDir ?? (yield* upgradesRoot()),
      );
    return result;
  });
  const run = yield* syncOnce();

  const key = outcomeKey(run);
  if (key !== undefined) {
    const fs = yield* FileSystem.FileSystem;
    const previous = (yield* fs.exists(paths.lastOutcome))
      ? (yield* fs.readFileString(paths.lastOutcome)).trim()
      : undefined;
    const message = notification(run);
    if (message !== undefined && key !== previous) yield* notify(NOTIFY_TITLE, message);
    yield* writeAtomic(paths.lastOutcome, key + "\n");
  }
  return run;
});

const nodeBinary = Effect.fn("schedule.nodeBinary")(function* () {
  const major = process.versions.node.split(".")[0];
  if (major !== "26")
    return yield* fail(`The job needs Node 26; this is Node ${process.versions.node}.`);
  return process.execPath;
});

const homeDir = Config.String("HOME").pipe(
  Effect.mapError((cause) => new LayerError({ message: "HOME is not set.", cause })),
);
const uid = () => process.getuid?.() ?? 0;

const options = Effect.fn("schedule.options")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* homeDir;
  const vpDir = path.join(home, ".local/share/vite-plus/bin");
  if (!(yield* fs.exists(path.join(vpDir, "vp"))))
    return yield* fail(`Vite+ is not installed at ${vpDir}.`);
  const claudeBin = yield* findCommand(
    "claude",
    yield* Config.String("PATH").pipe(Config.withDefault("")),
  );
  const resolved: ScheduleOptions = {
    home,
    repo: yield* repoRoot(),
    uid: uid(),
    nodeBin: yield* nodeBinary(),
    vpDir,
    ...(claudeBin ? { claudeBin } : {}),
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
    const resolved = yield* options();
    const paths = yield* installSchedule(resolved);
    yield* Console.log(
      `Installed ${paths.plist}.\nSyncs run from ${paths.checkout}: full at 03:00, quick at 04:00, 12:00 and 20:00.\n` +
        (resolved.claudeBin
          ? `Agent repairs use ${resolved.claudeBin}.`
          : "Agent repairs are off: claude is not on this shell's PATH. Install again from a shell where it is to turn them on."),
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

const runCommand = Command.make(
  "run",
  {
    full: Flag.Boolean("full").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run the full sync now, whatever the hour, and build its Nightly."),
    ),
  },
  ({ full }) =>
    homeDir.pipe(
      Effect.flatMap((home) => runScheduled({ home, full })),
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
).pipe(
  Command.withDescription(
    "What launchd runs: update the sync checkout, sync, build the shipped commit's Nightly, and notify.",
  ),
);

const scheduleCommand = Command.make("orbicient-schedule").pipe(
  Command.withDescription("Run the Orbicient sync three times a day and the full run daily."),
  Command.withSubcommands([installCommand, removeCommand, statusCommand, runCommand]),
);

if (import.meta.main)
  Command.run(scheduleCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
