#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- node:sqlite's backup API, lstat/statfs/hashing and terminal prompts have no Effect counterpart.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeReadlinePromises from "node:readline/promises";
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
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  NIGHTLY_APP_NAME,
  type NightlyLabel,
  appVersion,
  defaultInstallTarget,
  listNightlies,
  olderNightlyBuild,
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
  freeBytes: (dir: string) => Effect.Effect<number, InstallError>;
  cloneFile: (from: string, to: string) => Effect.Effect<void, InstallError, HostServices>;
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

const checkpointed = async (file: string) => {
  for (const suffix of ["-wal", "-journal"]) {
    const sidecar = file + suffix;
    if (NodeFS.existsSync(sidecar) && (await NodeFSP.lstat(sidecar)).size !== 0) return false;
  }
  return true;
};

/**
 * SQLite's backup API includes pending writes. A pre-cloned database must also match
 * byte for byte. Every database passes the same integrity and row count checks.
 */
const copyVerified = async (source: string, destination: string, cloned?: string) => {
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
        if (fromChild === cloned) {
          if (
            (await sha256(fromChild)) !== (await sha256(toChild)) ||
            !(await checkpointed(fromChild))
          )
            throw new Error("The main database changed during the backup");
        } else {
          const db = new NodeSqlite.DatabaseSync(fromChild, { readOnly: true, timeout: 10_000 });
          try {
            await NodeSqlite.backup(db, toChild);
          } finally {
            db.close();
          }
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
    freeBytes: (dir) =>
      attempt("Cannot measure free space", async () => {
        const space = await NodeFSP.statfs(dir);
        return space.bavail * space.bsize;
      }),
    cloneFile: (from, to) => runOk("/bin/cp", ["-c", from, to]).pipe(Effect.asVoid),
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

const cleanOlderInstalls = Effect.fn("installNightly.cleanOlderInstalls")(function* (
  backupDir: string,
  version: string,
  protectedPaths: readonly string[],
  host: InstallHost,
  status: (message: string) => Effect.Effect<void, never, FileSystem.FileSystem>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const backups = path.dirname(backupDir);
  const root = path.dirname(backups);
  const keep = yield* Effect.forEach([backupDir, ...protectedPaths], (p) => fs.realPath(p));
  const remove = Effect.fn("installNightly.removeOld")(function* (dir: string, bundle: string) {
    const real = yield* fs.realPath(dir);
    if (keep.some((item) => item === real || item.startsWith(real + path.sep))) return;
    if ((yield* host.runningPids(bundle)).length > 0) return;
    yield* fs.remove(dir, { recursive: true });
    yield* status("Removed " + dir);
  });
  const entries = (dir: string) =>
    attempt("Cannot inspect " + dir, () => NodeFSP.readdir(dir, { withFileTypes: true }));
  for (const item of yield* entries(backups)) {
    if (
      !item.isDirectory() ||
      item.name >= path.basename(backupDir) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/.test(item.name)
    )
      continue;
    const dir = path.join(backups, item.name);
    const contents = yield* entries(dir);
    if (
      contents.some((e) =>
        e.name === "install.log"
          ? !e.isFile()
          : !e.isDirectory() || !["profile", "previous", "userdata"].includes(e.name),
      ) ||
      !["install.log", "previous", "userdata"].every((name) =>
        contents.some((e) => e.name === name),
      )
    )
      continue;
    const previous = path.join(dir, "previous", NIGHTLY_APP_NAME);
    const log = yield* fs.readFileString(path.join(dir, "install.log"));
    if (
      !log
        .split("\n")
        .some(
          (line) =>
            line.includes("  VERIFIED. Orbicient Code ") &&
            line.endsWith(" is running. The backup and the previous app are in " + dir + "."),
        )
    )
      continue;
    if (!(yield* fs.exists(previous))) continue;
    yield* remove(dir, previous);
  }
  if (path.basename(backups) !== "backups") return;
  for (const build of yield* listNightlies(root)) {
    if (!olderNightlyBuild(build, path.basename(build.dir), version)) continue;
    if (!(yield* attempt("Cannot inspect build", () => NodeFSP.lstat(build.dir))).isDirectory())
      continue;
    const files = yield* entries(build.dir);
    if (
      files.length !== 2 ||
      !files.some((f) => f.name === "app" && f.isDirectory()) ||
      !files.some((f) => f.name === "nightly.json" && f.isFile())
    )
      continue;
    const apps = yield* entries(path.join(build.dir, "app"));
    if (apps.length !== 1 || !apps[0]?.isDirectory() || apps[0].name !== NIGHTLY_APP_NAME) continue;
    const bundle = path.join(build.dir, "app", NIGHTLY_APP_NAME);
    if ((yield* appVersion(bundle)) === build.version) yield* remove(build.dir, bundle);
  }
});

export type InstallOptions = {
  /** Passed explicitly by the owner; otherwise an interactive terminal stands for the owner. */
  owner: boolean;
  interactive: boolean;
  /** The environment the install runs in; an agent's shell is refused. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The build's label from its record; undefined when the app is no recorded build. */
  label?: NightlyLabel;
  /** Passed explicitly by the owner to install a build that is not fully tested. */
  allowQuickChecked?: boolean;
  /** Asks the owner a question in the terminal and returns what they typed. */
  confirm?: (question: string) => Effect.Effect<string, InstallError>;
  target?: string;
  dataDir?: string;
  profileDir?: string;
  backupsDir?: string;
  launchTimeoutMs?: number;
  pollMs?: number;
  host?: InstallHost;
};

/** Variables Claude Code, Codex and Orbicient's own agent and terminal shells set (the base sets T3's name). */
const agentVariable = (env: Readonly<Record<string, string | undefined>>) =>
  Object.keys(env).find(
    (name) =>
      env[name] !== undefined &&
      (name === "CLAUDECODE" ||
        name === "CLAUDE_CODE_ENTRYPOINT" ||
        name === "ORBICIENT_THREAD_ID" ||
        name === "T3CODE_THREAD_ID" ||
        name.startsWith("CODEX_")),
  );

const askOnTerminal = (question: string) =>
  attempt("Cannot read the confirmation", async () => {
    const prompt = NodeReadlinePromises.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      return await prompt.question(question);
    } finally {
      prompt.close();
    }
  });

/**
 * Installs the Nightly at `appPath` over the owner's, run only by the owner: waits for the app to
 * quit (never signals it), backs up data and profile with proof, swaps, relaunches and verifies.
 * A failed launch puts the backed-up data back before reopening the previous app, or opens nothing.
 */
export const installNightly = Effect.fn("installNightly")(function* (
  appPath: string,
  options: InstallOptions,
) {
  const agent = agentVariable(options.env ?? process.env);
  if (agent !== undefined)
    return yield* fail(
      `An agent's shell is running this (${agent} is set). Only the owner installs a Nightly, from their own terminal.`,
    );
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
  const confirm = options.confirm ?? askOnTerminal;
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
  const version = yield* appVersion(appPath);
  if (version === undefined) return yield* fail(`${appPath} does not say which version it is`);
  const label = options.label ?? "unlabelled";
  if (label !== "fully tested" && !options.allowQuickChecked)
    return yield* fail(
      `${appPath} is ${label}, and only a fully tested build installs. Get one with: vp run orbicient:schedule -- run --full. To install this one anyway, pass --allow-quick-checked.`,
    );
  const expected = `${version} ${label}`;
  const typed = yield* confirm(
    `This installs Orbicient Code ${version} (${label}) over ${target}.\nAfter verification, older successful backups and older Nightly builds are removed.\nType ${expected} to go on: `,
  );
  if (typed.trim() !== expected)
    return yield* fail("The install was not confirmed; nothing was changed.");

  const stamp = (yield* isoNow).replaceAll(":", "-");
  const backupDir = path.join(backupsDir, stamp);
  yield* tryFs("Cannot make the backups folder", fs.makeDirectory(backupsDir, { recursive: true }));
  yield* tryFs("Cannot make the backup folder", fs.makeDirectory(backupDir, { mode: 0o700 }));
  const logFile = path.join(backupDir, "install.log");
  const status = (message: string) =>
    Console.log(message).pipe(
      Effect.andThen(isoNow),
      Effect.flatMap((at) => fs.writeFileString(logFile, `${at}  ${message}\n`, { flag: "a" })),
      Effect.ignore,
    );
  const namesBackup = (error: InstallError) =>
    error.message.includes(backupDir)
      ? error
      : new InstallError({ message: `${error.message}. The backup folder is ${backupDir}.` });

  return yield* Effect.gen(function* () {
    const sameDevice = yield* attempt("Cannot compare disks", async () => {
      const [a, b] = await Promise.all([
        NodeFSP.stat(path.dirname(target)),
        NodeFSP.stat(backupDir),
      ]);
      return a.dev === b.dev;
    });
    if (!sameDevice)
      return yield* fail(
        `${backupsDir} must be on the same disk as ${target} to keep the previous app`,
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

    const dataBackup = path.join(backupDir, "userdata");
    const main = path.join(dataDir, "statev2.sqlite");
    const reserve = 1024 ** 3;
    const available = host.freeBytes(backupDir).pipe(Effect.map((bytes) => bytes - reserve));
    const needed = yield* attempt("Cannot measure the backup", async () => {
      const data = await sizeOf(dataDir);
      const profile = NodeFS.existsSync(profileDir) ? await sizeOf(profileDir) : 0;
      const cloneable =
        databases.includes(main) && (await checkpointed(main))
          ? (await NodeFSP.stat(main)).size
          : 0;
      return { total: data + profile, cloneable };
    });
    const free = yield* available;
    const noSpace = fail("Not enough disk space to back up Orbicient in " + backupDir);
    let cloned: string | undefined;
    if (free < needed.total) {
      // cp -c can fall back to a physical copy. Budget for that and recheck before continuing.
      if (!needed.cloneable || free < Math.max(needed.cloneable, needed.total - needed.cloneable))
        return yield* noSpace;
      yield* status("Using a copy-on-write backup of the closed database to save disk space.");
      yield* tryFs("Cannot prepare the backup", fs.makeDirectory(dataBackup, { mode: 0o700 }));
      yield* host.cloneFile(main, path.join(dataBackup, "statev2.sqlite"));
      if ((yield* available) < needed.total - needed.cloneable) return yield* noSpace;
      cloned = main;
    }

    const profileBackup = path.join(backupDir, "profile");
    yield* status("Backing up the data folder. This can take several minutes.");
    yield* attempt("The data folder backup failed; nothing was installed", () =>
      copyVerified(dataDir, dataBackup, cloned),
    );
    const profileBackedUp = yield* tryFs("Cannot read the app profile", fs.exists(profileDir));
    if (profileBackedUp) {
      yield* status("Backing up the app profile.");
      yield* attempt("The app profile backup failed; nothing was installed", () =>
        copyVerified(profileDir, profileBackup),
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
    yield* fs.rename(staged, target).pipe(
      Effect.catch((error) =>
        fs.rename(previous, target).pipe(
          Effect.matchEffect({
            onFailure: () =>
              fail(
                `Cannot put the new app in place: ${error.message}. The previous app is at ${previous}; move it back to ${target} to use it`,
              ),
            onSuccess: () => Effect.fail(failWith("Cannot put the new app in place")(error)),
          }),
        ),
      ),
    );

    const launchAndVerify = Effect.gen(function* () {
      const since = yield* Clock.currentTimeMillis;
      yield* status(
        `Opening Orbicient Code ${version}. Keep this terminal open while it verifies.`,
      );
      yield* host.launch(target);
      let started = false;
      for (let attempt = 0; attempt < attempts && !started; attempt++) {
        started = yield* host.started(target, since);
        if (!started) yield* host.wait(pollMs);
      }
      if (!started) return yield* fail("The new app did not open its window and server in time");
      for (const db of databases) {
        const name = path.basename(db);
        const backedUp = yield* attemptSync("Cannot read the backup", () =>
          inspectDatabase(path.join(dataBackup, name)),
        );
        const live = yield* attemptSync("The database did not open cleanly", () =>
          inspectDatabase(db),
        );
        const lost = Object.keys(backedUp).filter((table) => !(table in live));
        if (lost.length > 0) return yield* fail(`The database lost tables: ${lost.join(", ")}`);
        yield* status(`${name} opened cleanly with every table.`);
      }
    });

    const failedData = path.join(backupDir, "failed-userdata");
    const failedProfile = path.join(backupDir, "failed-profile");
    const failedApp = path.join(backupDir, "failed", path.basename(target));

    // The new app may have migrated the database; the previous app must not open it.
    const restoreData = Effect.gen(function* () {
      yield* tryFs("Cannot move the failed data aside", fs.rename(dataDir, failedData));
      if (yield* tryFs("Cannot read the app profile", fs.exists(profileDir)))
        yield* tryFs("Cannot move the failed profile aside", fs.rename(profileDir, failedProfile));
      yield* status("Putting the backed-up data back.");
      yield* attempt("Cannot put the backed-up data back", () => copyVerified(dataBackup, dataDir));
      if (profileBackedUp)
        yield* attempt("Cannot put the backed-up profile back", () =>
          copyVerified(profileBackup, profileDir),
        );
    });

    const restore = Effect.fn("installNightly.restore")(function* (reason: InstallError) {
      yield* status(`${reason.message}. Putting the backed-up data and the previous app back.`);
      if (!(yield* idle)) {
        yield* status(
          "Quit Orbicient Code (Nightly) with Command-Q; the previous app then comes back.",
        );
        while (!(yield* idle)) yield* host.wait(pollMs);
      }
      yield* restoreData.pipe(
        Effect.catch((error) =>
          fail(
            [
              `${reason.message}, and then the data could not be put back (${error.message}). The previous app was not reopened.`,
              `  The verified backup: ${dataBackup}${profileBackedUp ? ` and ${profileBackup}` : ""}`,
              `  What the failed launch left: ${failedData} and ${failedProfile}, if they were moved there`,
              `  The previous app: ${previous}`,
              `  The new app is still installed at ${target}`,
              "To go back by hand, with Orbicient quit:",
              `  1. Move ${dataDir} aside if it is there, then copy ${dataBackup} to ${dataDir}.`,
              profileBackedUp
                ? `  2. Move ${profileDir} aside if it is there, then copy ${profileBackup} to ${profileDir}.`
                : `  2. Move ${profileDir} aside if it is there.`,
              `  3. Move ${target} aside, then move ${previous} to ${target}, and open it.`,
            ].join("\n"),
          ),
        ),
      );
      yield* tryFs("Cannot make the failed-app folder", fs.makeDirectory(path.dirname(failedApp)));
      yield* tryFs("Cannot move the new app aside", fs.rename(target, failedApp));
      yield* fs.rename(previous, target).pipe(
        Effect.mapError(
          (error) =>
            new InstallError({
              message: `Cannot put the previous app back: ${error.message}. The data is restored. The previous app is at ${previous}; move it to ${target} to use it`,
            }),
        ),
      );
      yield* host.launch(target);
      return yield* fail(
        `${reason.message}; the backed-up data and the previous app were restored and reopened. The data backup is in ${backupDir}; what the failed launch left is in ${failedData}.`,
      );
    });

    yield* launchAndVerify.pipe(Effect.catch(restore));
    yield* status(
      `VERIFIED. Orbicient Code ${version} is running. The backup and the previous app are in ${backupDir}.`,
    );
    const keep = [target, appPath, dataDir, ...(profileBackedUp ? [profileDir] : [])];
    yield* cleanOlderInstalls(backupDir, version, keep, host, status).pipe(
      Effect.catch((error) =>
        status("The install succeeded. Cleanup was incomplete. " + error.message),
      ),
    );
    return { version, backupDir };
  }).pipe(
    Effect.mapError(namesBackup),
    Effect.tapError((error) => status(error.message)),
  );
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
    allowQuickChecked: Flag.Boolean("allow-quick-checked").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Install a build that is not fully tested."),
    ),
    target: Flag.String("target").pipe(
      Flag.withDescription("The installed app to replace; defaults to the owner's Nightly."),
      Flag.optional,
    ),
  },
  ({ app, owner, allowQuickChecked, target }) =>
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
        allowQuickChecked,
        ...(record ? { label: record.label } : {}),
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
