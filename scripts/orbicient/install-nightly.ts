#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - node:sqlite's backup API and lstat/statfs/hashing have no Effect counterpart.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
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
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  NIGHTLY_APP_NAME,
  appVersion,
  defaultInstallTarget,
  listNightlies,
  upgradesRoot,
} from "./nightly.ts";

export class InstallError extends Schema.TaggedError<InstallError>()("InstallError", {
  message: Schema.String,
}) {}

const fail = (message: string) => Effect.fail(new InstallError({ message }));
const failWith = (what: string) => (error: unknown) =>
  new InstallError({
    message: `${what}: ${error instanceof Error ? error.message : String(error)}`,
  });

const attempt = <A>(what: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: failWith(what) });
const attemptSync = <A>(what: string, run: () => A) =>
  Effect.try({ try: run, catch: failWith(what) });
const isoNow = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => DateTime.formatIso(DateTime.makeUnsafe(millis))),
);

type HostServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

/** What the install needs from the machine; tests stand in for every part. Nothing here signals a process. */
export type InstallHost = {
  /** Processes running from inside the app bundle at `app`. */
  runningPids: (app: string) => Effect.Effect<ReadonlyArray<number>, InstallError, HostServices>;
  fileInUse: (file: string) => Effect.Effect<boolean, InstallError, HostServices>;
  /** Fails unless `app` is a signed Orbicient bundle. */
  verifyApp: (app: string) => Effect.Effect<void, InstallError, HostServices>;
  launch: (app: string) => Effect.Effect<void, InstallError, HostServices>;
  /** Whether the app at `app` has opened its window and server since `sinceMs`. */
  started: (app: string, sinceMs: number) => Effect.Effect<boolean, never, HostServices>;
  wait: (ms: number) => Effect.Effect<void>;
};

const SQLITE_MAGIC = "SQLite format 3\0";
const SQLITE_SIDECARS = ["-wal", "-shm", "-journal"];

const isSqlite = async (file: string) => {
  const handle = await NodeFSP.open(file, "r");
  try {
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, 16, 0);
    return bytesRead === 16 && buffer.toString("latin1") === SQLITE_MAGIC;
  } finally {
    await handle.close();
  }
};

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = NodeCrypto.createHash("sha256");
    NodeFS.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });

type TableCounts = Record<string, number>;

/** Integrity check and row counts of every table, read only. */
const inspectDatabase = (file: string): TableCounts => {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true, timeout: 10_000 });
  try {
    const check = db.prepare("PRAGMA quick_check").get();
    if (check?.["quick_check"] !== "ok") throw new Error(`${file} failed its integrity check`);
    const counts: TableCounts = {};
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all();
    for (const row of tables) {
      const name = String(row["name"]);
      const count = db.prepare(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`).get();
      counts[name] = Number(count?.["n"]);
    }
    return counts;
  } finally {
    db.close();
  }
};

type BackupEntry = { relative: string; database?: TableCounts };

/**
 * Copies `source` into `destination` and proves the copy: SQLite files go through SQLite's backup
 * API (their -wal/-shm/-journal files are folded in) and must pass an integrity check with the same
 * row counts; every other file must hash the same. Sockets and other special files are skipped.
 */
const copyVerified = async (source: string, destination: string) => {
  const entries: BackupEntry[] = [];
  const walk = async (relative: string) => {
    const from = relative ? `${source}/${relative}` : source;
    const to = relative ? `${destination}/${relative}` : destination;
    await NodeFSP.mkdir(to, { recursive: true, mode: 0o700 });
    const names = (await NodeFSP.readdir(from)).sort();
    for (const name of names) {
      const child = relative ? `${relative}/${name}` : name;
      const fromChild = `${from}/${name}`;
      const toChild = `${to}/${name}`;
      const sidecarOf = SQLITE_SIDECARS.find((suffix) => name.endsWith(suffix));
      if (sidecarOf && names.includes(name.slice(0, -sidecarOf.length))) {
        const base = `${from}/${name.slice(0, -sidecarOf.length)}`;
        if ((await NodeFSP.lstat(base)).isFile() && (await isSqlite(base))) continue;
      }
      const stat = await NodeFSP.lstat(fromChild);
      if (stat.isDirectory()) await walk(child);
      else if (stat.isSymbolicLink()) {
        await NodeFSP.symlink(await NodeFSP.readlink(fromChild), toChild);
        entries.push({ relative: child });
      } else if (stat.isFile() && (await isSqlite(fromChild))) {
        const db = new NodeSqlite.DatabaseSync(fromChild, { readOnly: true, timeout: 10_000 });
        try {
          await NodeSqlite.backup(db, toChild);
        } finally {
          db.close();
        }
        entries.push({ relative: child, database: inspectDatabase(fromChild) });
      } else if (stat.isFile()) {
        await NodeFSP.copyFile(fromChild, toChild);
        entries.push({ relative: child });
      }
    }
  };
  await walk("");
  for (const entry of entries) {
    const from = `${source}/${entry.relative}`;
    const to = `${destination}/${entry.relative}`;
    if (entry.database) {
      const copied = inspectDatabase(to);
      if (JSON.stringify(copied) !== JSON.stringify(entry.database))
        throw new Error(`The backup of ${entry.relative} does not hold the same rows`);
    } else if ((await NodeFSP.lstat(from)).isSymbolicLink()) {
      if ((await NodeFSP.readlink(from)) !== (await NodeFSP.readlink(to)))
        throw new Error(`The backup of link ${entry.relative} differs`);
    } else if ((await sha256(from)) !== (await sha256(to))) {
      throw new Error(`The backup of ${entry.relative} differs`);
    }
  }
  return entries;
};

const sizeOf = async (dir: string): Promise<number> => {
  let total = 0;
  for (const name of await NodeFSP.readdir(dir)) {
    const stat = await NodeFSP.lstat(`${dir}/${name}`);
    total += stat.isDirectory() ? await sizeOf(`${dir}/${name}`) : stat.size;
  }
  return total;
};

const run = Effect.fn("installNightly.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" }));
      const [stdout, stderr, exit] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout: stdout.trim(), stderr: stderr.trim(), exit: Number(exit) };
    }),
  ).pipe(Effect.mapError(failWith(`${command} could not run`)));
});

const runOk = (command: string, args: ReadonlyArray<string>) =>
  run(command, args).pipe(
    Effect.flatMap((result) =>
      result.exit === 0
        ? Effect.succeed(result.stdout)
        : fail(`${command} ${args.join(" ")} failed: ${result.stderr}`),
    ),
  );

const connects = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = NodeNet.createConnection({ host: "127.0.0.1", port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resume(Effect.succeed(ok));
    };
    socket.setTimeout(1500, () => finish(false));
    socket.once("error", () => finish(false));
    socket.once("connect", () => finish(true));
  });

const RuntimeState = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, port: Schema.Int }));
const RendererRecord = Schema.fromJsonString(
  Schema.Struct({
    surface: Schema.String,
    event: Schema.String,
    mainPid: Schema.Int,
    timestampUnixMs: Schema.Number,
  }),
);

const decodeRuntimeState = Schema.decodeEffect(RuntimeState);
const decodeRendererRecord = Schema.decodeEffect(RendererRecord);

/** The machine's processes, `open` and the app's own startup files in `dataDir`. */
export const macHost = (dataDir: string): InstallHost => {
  const commandOf = (pid: number) =>
    run("/bin/ps", ["-p", String(pid), "-o", "comm="]).pipe(
      Effect.map((result) => (result.exit === 0 ? result.stdout : undefined)),
    );
  return {
    runningPids: (app) =>
      runOk("/bin/ps", ["-axo", "pid=,comm="]).pipe(
        Effect.map((out) =>
          out
            .split("\n")
            .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
            .filter((match) => match !== null && match[2]!.startsWith(`${app}/`))
            .map((match) => Number(match![1])),
        ),
      ),
    fileInUse: (file) =>
      run("/usr/sbin/lsof", ["-t", "--", file]).pipe(
        Effect.flatMap((result) =>
          result.exit === 1 && !result.stdout
            ? Effect.succeed(false)
            : result.exit === 0
              ? Effect.succeed(true)
              : fail(`lsof could not tell whether ${file} is open: ${result.stderr}`),
        ),
      ),
    verifyApp: Effect.fn("macHost.verifyApp")(function* (app: string) {
      const id = yield* runOk("/usr/bin/plutil", [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        `${app}/Contents/Info.plist`,
      ]);
      if (id !== "com.orbicient.code") return yield* fail(`${app} is not Orbicient Code (${id})`);
      yield* runOk("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    }),
    launch: (app) => runOk("/usr/bin/open", ["-a", app]).pipe(Effect.asVoid),
    started: Effect.fn("macHost.started")(
      function* (app: string, sinceMs: number) {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateFile = path.join(dataDir, "server-runtime.json");
        const stat = yield* fs.stat(stateFile);
        if (
          Option.match(stat.mtime, { onNone: () => true, onSome: (at) => at.getTime() < sinceMs })
        )
          return false;
        const state = yield* decodeRuntimeState(yield* fs.readFileString(stateFile));
        if (!(yield* commandOf(state.pid))) return false;
        const history = yield* fs.readFileString(
          path.join(dataDir, "logs/renderer-history.ndjson"),
        );
        let mainPid: number | undefined;
        for (const line of history.split("\n").reverse()) {
          const record = yield* decodeRendererRecord(line).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          if (
            record?.surface === "main" &&
            record.event === "dom-ready" &&
            record.timestampUnixMs >= sinceMs
          ) {
            mainPid = record.mainPid;
            break;
          }
        }
        if (mainPid === undefined) return false;
        const executable = `${app}/Contents/MacOS/${path.basename(app, ".app")}`;
        if ((yield* commandOf(mainPid)) !== executable) return false;
        return yield* connects(state.port);
      },
      Effect.orElseSucceed(() => false),
    ),
    wait: (ms) => Effect.sleep(Duration.millis(ms)),
  };
};

export type InstallOptions = {
  /** Passed explicitly by the owner; otherwise an interactive terminal stands for the owner. */
  owner: boolean;
  interactive: boolean;
  target?: string;
  dataDir?: string;
  profileDir?: string;
  backupsDir?: string;
  launchTimeoutMs?: number;
  pollMs?: number;
  host?: InstallHost;
};

/**
 * Installs the Nightly app at `appPath` over the owner's Nightly, run only by the owner. It waits
 * for the running app to quit (it never quits or signals it), backs up the data folder and the
 * Electron profile with a verified copy, swaps the app keeping the previous bundle, relaunches and
 * verifies; when the new app does not start, it puts the previous bundle back and opens it.
 */
export const installNightly = Effect.fn("installNightly")(function* (
  appPath: string,
  options: InstallOptions,
) {
  if (!options.owner && !options.interactive)
    return yield* fail(
      "Only the owner installs a Nightly: run vp run orbicient:install-nightly yourself in a terminal, or pass --owner.",
    );
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* Config.String("HOME").pipe(Effect.mapError(failWith("HOME is not set")));
  const target = options.target ?? (yield* defaultInstallTarget().pipe(Effect.orDie));
  const dataDir = options.dataDir ?? path.join(home, ".orbicient/userdata");
  const profileDir = options.profileDir ?? path.join(home, "Library/Application Support/orbicient");
  const backupsDir =
    options.backupsDir ?? path.join(yield* upgradesRoot().pipe(Effect.orDie), "backups");
  const host = options.host ?? macHost(dataDir);
  const pollMs = options.pollMs ?? 1200;
  const attempts = Math.ceil((options.launchTimeoutMs ?? 240_000) / pollMs);
  const tryFs = <A, E, R>(what: string, effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError(failWith(what)));

  // Preflight: nothing is written until every check passes.
  if (path.basename(appPath) !== path.basename(target))
    return yield* fail(`${appPath} is not a ${path.basename(target)} bundle`);
  for (const [what, dir] of [
    ["The new app", appPath],
    ["The installed app", target],
    ["The data folder", dataDir],
  ] as const)
    if (!(yield* fs.exists(dir))) return yield* fail(`${what} is missing: ${dir}`);
  yield* host.verifyApp(appPath);
  const version = (yield* appVersion(appPath)) ?? "unknown version";

  const stamp = (yield* isoNow).replaceAll(":", "-");
  const backupDir = path.join(backupsDir, stamp);
  yield* tryFs("Cannot make the backup folder", fs.makeDirectory(backupDir, { recursive: true }));
  const sameDevice = yield* attempt("Cannot compare disks", async () => {
    const [a, b] = await Promise.all([NodeFSP.stat(path.dirname(target)), NodeFSP.stat(backupDir)]);
    return a.dev === b.dev;
  });
  if (!sameDevice)
    return yield* fail(
      `${backupsDir} must be on the same disk as ${target} to keep the previous app`,
    );

  const logFile = path.join(backupDir, "install.log");
  const status = (message: string) =>
    Console.log(message).pipe(
      Effect.andThen(isoNow),
      Effect.flatMap((at) => fs.writeFileString(logFile, `${at}  ${message}\n`, { flag: "a" })),
      Effect.ignore,
    );

  const databases = yield* attempt("Cannot read the data folder", async () => {
    const found: string[] = [];
    for (const name of await NodeFSP.readdir(dataDir)) {
      const file = path.join(dataDir, name);
      if ((await NodeFSP.lstat(file)).isFile() && (await isSqlite(file))) found.push(file);
    }
    return found;
  });

  const idle = Effect.gen(function* () {
    if ((yield* host.runningPids(target)).length > 0) return false;
    for (const db of databases) if (yield* host.fileInUse(db)) return false;
    return true;
  });

  yield* status(`Installing Orbicient Code ${version} from ${appPath}`);
  if (!(yield* idle)) {
    yield* status(
      "Waiting for Orbicient to quit. Quit Orbicient Code (Nightly) with Command-Q when ready; the backup starts by itself.",
    );
    while (!(yield* idle)) yield* host.wait(pollMs);
  }

  const needed = yield* attempt("Cannot measure the backup", async () => {
    const data = await sizeOf(dataDir);
    const profile = NodeFS.existsSync(profileDir) ? await sizeOf(profileDir) : 0;
    const space = await NodeFSP.statfs(backupDir);
    return { needed: data + profile + 1024 ** 3, free: space.bavail * space.bsize };
  });
  if (needed.free < needed.needed)
    return yield* fail(`Not enough disk space to back up Orbicient in ${backupDir}`);

  yield* status("Backing up the data folder. This can take several minutes.");
  yield* attempt("The data folder backup failed; nothing was installed", () =>
    copyVerified(dataDir, path.join(backupDir, "userdata")),
  );
  if (yield* fs.exists(profileDir)) {
    yield* status("Backing up the app profile.");
    yield* attempt("The app profile backup failed; nothing was installed", () =>
      copyVerified(profileDir, path.join(backupDir, "profile")),
    );
  }
  if (!(yield* idle))
    return yield* fail("Orbicient was opened during the backup; nothing was installed.");
  yield* status(`Backup verified in ${backupDir}.`);

  const staged = path.join(path.dirname(target), `.${path.basename(target)}.incoming`);
  yield* tryFs(
    "Cannot clear an old staged app",
    fs.remove(staged, { recursive: true, force: true }),
  );
  yield* attempt("Cannot copy the new app next to the installed one", () =>
    NodeFSP.cp(appPath, staged, { recursive: true, verbatimSymlinks: true }),
  );
  yield* host.verifyApp(staged);

  const previous = path.join(backupDir, "previous", path.basename(target));
  yield* tryFs("Cannot make the previous-app folder", fs.makeDirectory(path.dirname(previous)));
  yield* tryFs("Cannot move the installed app aside", fs.rename(target, previous));
  yield* fs
    .rename(staged, target)
    .pipe(
      Effect.catch((error) =>
        fs
          .rename(previous, target)
          .pipe(
            Effect.ignore,
            Effect.andThen(Effect.fail(failWith("Cannot put the new app in place")(error))),
          ),
      ),
    );

  const launchAndVerify = Effect.gen(function* () {
    const since = yield* Clock.currentTimeMillis;
    yield* status(`Opening Orbicient Code ${version}. Keep this terminal open while it verifies.`);
    yield* host.launch(target);
    let started = false;
    for (let attempt = 0; attempt < attempts && !started; attempt++) {
      started = yield* host.started(target, since);
      if (!started) yield* host.wait(pollMs);
    }
    if (!started) return yield* fail("The new app did not open its window and server in time");
    for (const db of databases) {
      const backedUp = yield* attemptSync("Cannot read the backup", () =>
        inspectDatabase(path.join(backupDir, "userdata", path.basename(db))),
      );
      const live = yield* attemptSync("The database did not open cleanly", () =>
        inspectDatabase(db),
      );
      const lost = Object.keys(backedUp).filter((table) => !(table in live));
      if (lost.length > 0) return yield* fail(`The database lost tables: ${lost.join(", ")}`);
    }
  });

  const restore = Effect.fn("installNightly.restore")(function* (reason: InstallError) {
    yield* status(`${reason.message}. Putting the previous app back.`);
    if (!(yield* idle)) {
      yield* status(
        "Quit Orbicient Code (Nightly) with Command-Q; the previous app then comes back.",
      );
      while (!(yield* idle)) yield* host.wait(pollMs);
    }
    const failed = path.join(backupDir, "failed", path.basename(target));
    yield* tryFs("Cannot make the failed-app folder", fs.makeDirectory(path.dirname(failed)));
    yield* tryFs("Cannot move the new app aside", fs.rename(target, failed));
    yield* tryFs("Cannot put the previous app back", fs.rename(previous, target));
    yield* host.launch(target);
    const message = `${reason.message}; the previous app was restored and reopened. The data backup is in ${backupDir}.`;
    yield* status(message);
    return yield* fail(message);
  });

  yield* launchAndVerify.pipe(Effect.catch(restore));
  yield* status(
    `VERIFIED. Orbicient Code ${version} is running. The backup and the previous app are in ${backupDir}.`,
  );
  return { version, backupDir };
});

const command = Command.make(
  "orbicient-install-nightly",
  {
    app: Argument.String("app").pipe(
      Argument.withDescription("The Nightly app to install; defaults to the newest build."),
      Argument.optional,
    ),
    owner: Flag.Boolean("owner").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Confirm the owner runs this, when there is no terminal."),
    ),
    target: Flag.String("target").pipe(
      Flag.withDescription("The installed app to replace; defaults to the owner's Nightly."),
      Flag.optional,
    ),
  },
  ({ app, owner, target }) =>
    Effect.gen(function* () {
      const builds = yield* listNightlies(yield* upgradesRoot());
      const chosen =
        app._tag === "Some"
          ? app.value
          : builds[0]
            ? `${builds[0].dir}/app/${NIGHTLY_APP_NAME}`
            : yield* fail("No Nightly build found; run vp run orbicient:nightly first.");
      const record = builds.find((build) => chosen.startsWith(`${build.dir}/`));
      if (record)
        yield* Console.log(`${record.version} (${record.label}) built from ${record.commit}`);
      yield* installNightly(chosen, {
        owner,
        interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
        ...(target._tag === "Some" ? { target: target.value } : {}),
      });
    }).pipe(
      Effect.catch((error) =>
        Console.error(
          "orbicient:install-nightly failed: " +
            (error instanceof Error ? error.message : String(error)),
        ).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1)))),
      ),
    ),
).pipe(
  Command.withDescription(
    "Install a Nightly build over the owner's Nightly: waits for it to quit, backs up, swaps, relaunches and verifies.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
