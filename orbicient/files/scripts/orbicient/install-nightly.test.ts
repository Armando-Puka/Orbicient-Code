import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type InstallHost, installNightly } from "./install-nightly.ts";
import { NIGHTLY_APP_NAME } from "./nightly.ts";

const VERSION = "0.1.13-nightly.20261219.1";

const plist = (version: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>
`;

const readThreads = (file: string) => {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row["name"]));
    const rows = Number(db.prepare("SELECT count(*) AS n FROM threads").get()?.["n"]);
    return { tables, rows };
  } finally {
    db.close();
  }
};

const installFixture = Effect.fn("installFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-install-test-" });
  const write = Effect.fn("installFixture.write")(function* (file: string, body: string) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, body);
  });
  const dataDir = path.join(root, "userdata");
  const profileDir = path.join(root, "profile");
  const target = path.join(root, "release-nightly/app", NIGHTLY_APP_NAME);
  const incoming = path.join(
    root,
    "Orbicient Upgrades/Orbicient-Nightly-20261219.1/app",
    NIGHTLY_APP_NAME,
  );
  const backupsDir = path.join(root, "Orbicient Upgrades/backups");

  yield* write(path.join(dataDir, "settings.json"), '{ "theme": "dark" }\n');
  const db = new NodeSqlite.DatabaseSync(path.join(dataDir, "statev2.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT PRIMARY KEY)");
  for (let n = 0; n < 50; n++) db.prepare("INSERT INTO threads VALUES (?)").run(`thread-${n}`);
  db.close();
  yield* write(path.join(profileDir, "Local Storage/leveldb/000003.log"), "profile bytes\n");
  yield* write(path.join(target, "Contents/marker"), "old\n");
  yield* write(path.join(incoming, "Contents/marker"), "new\n");
  yield* write(path.join(incoming, "Contents/Info.plist"), plist(VERSION));

  const marker = (app: string) => fs.readFileString(path.join(app, "Contents/marker"));
  return { root, dataDir, profileDir, target, incoming, backupsDir, marker, write };
});

type Fixture = Effect.Success<ReturnType<typeof installFixture>>;

type Behaviour = {
  quitsAfterChecks: number;
  starts: boolean;
  /** The new app migrates the live database and writes to the profile, as a first launch can. */
  migrates?: boolean;
  /** Something sits where the failed data would be moved, so restoring the data fails. */
  blocksDataRestore?: boolean;
};

/** Processes, launches and startup checks stand in for the real app. */
const fakeHost = (t: Fixture, behaviour: Behaviour) => {
  const events: string[] = [];
  let checks = 0;
  let launched = 0;
  const host: InstallHost = {
    freeBytes: () => Effect.succeed(100 * 1024 ** 3),
    cloneFile: (from, to) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        yield* fs.copyFile(from, to);
      }).pipe(Effect.orDie),
    // The running app quits after a few checks; a launched app that never starts exits by itself.
    runningPids: () =>
      Effect.sync(() => {
        checks++;
        events.push("ps");
        return launched === 0 && checks <= behaviour.quitsAfterChecks ? [4242] : [];
      }),
    fileInUse: () => Effect.succeed(false),
    verifyApp: () => Effect.void,
    launch: (app) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        launched++;
        const backups = (yield* fs.exists(t.backupsDir))
          ? yield* fs.readDirectory(t.backupsDir)
          : [];
        const backedUp =
          backups.length === 1 &&
          (yield* fs.exists(path.join(t.backupsDir, backups[0]!, "userdata/statev2.sqlite")));
        const which = (yield* t.marker(app)).trim();
        const live = readThreads(path.join(t.dataDir, "statev2.sqlite"));
        events.push(
          `launch ${which} backup:${backedUp} rows:${live.rows} tables:${live.tables.join(",")}`,
        );
        if (which !== "new") return;
        if (behaviour.migrates) {
          const db = new NodeSqlite.DatabaseSync(path.join(t.dataDir, "statev2.sqlite"));
          db.exec("CREATE TABLE migration_165 (id INTEGER); INSERT INTO threads VALUES ('new')");
          db.close();
          yield* fs.writeFileString(path.join(t.dataDir, "settings.json"), '{ "theme": "new" }\n');
          yield* t.write(path.join(t.profileDir, "new-app-cache"), "new\n");
        }
        if (behaviour.blocksDataRestore)
          yield* t.write(path.join(t.backupsDir, backups[0]!, "failed-userdata/in-the-way"), "x\n");
      }).pipe(Effect.orDie),
    started: () => Effect.succeed(behaviour.starts),
    wait: () => Effect.void,
  };
  return { host, events };
};

const ownerRun = (t: Fixture, host: InstallHost) => ({
  owner: true,
  interactive: false,
  env: {},
  label: "fully tested" as const,
  confirm: () => Effect.succeed(`${VERSION} fully tested`),
  target: t.target,
  dataDir: t.dataDir,
  profileDir: t.profileDir,
  backupsDir: t.backupsDir,
  launchTimeoutMs: 50,
  pollMs: 10,
  host,
});

it.layer(NodeServices.layer)("install nightly", (it) => {
  it.effect("install refuses to run while not started by the owner (no TTY or flag)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true });

      const error = yield* installNightly(t.incoming, {
        ...ownerRun(t, host),
        owner: false,
      }).pipe(Effect.flip);

      expect(error.message).toContain("owner");
      expect(events).toEqual([]);
      expect(yield* fs.exists(t.backupsDir)).toBe(false);
      expect(yield* t.marker(t.target)).toBe("old\n");
      expect(yield* t.marker(t.incoming)).toBe("new\n");
    }),
  );

  it.effect("install refuses under an agent's environment even with --owner", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true });
      for (const env of [
        { CLAUDECODE: "1" },
        { CODEX_THREAD_ID: "thread" },
        { ORBICIENT_THREAD_ID: "thread" },
        { T3CODE_THREAD_ID: "thread" },
      ]) {
        let asked = false;
        const error = yield* installNightly(t.incoming, {
          ...ownerRun(t, host),
          interactive: true,
          env,
          confirm: () => Effect.sync(() => ((asked = true), VERSION)),
        }).pipe(Effect.flip);
        expect(error.message).toContain(Object.keys(env)[0]!);
        expect(asked).toBe(false);
      }
      expect(events).toEqual([]);
      expect(yield* fs.exists(t.backupsDir)).toBe(false);
      expect(yield* t.marker(t.target)).toBe("old\n");
    }),
  );

  it.effect("install refuses unless the owner types the version being installed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true });
      const asked: string[] = [];

      const error = yield* installNightly(t.incoming, {
        ...ownerRun(t, host),
        confirm: (question) => Effect.sync(() => (asked.push(question), "yes")),
      }).pipe(Effect.flip);

      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain(VERSION);
      expect(error.message).toContain("not confirmed");
      expect(events).toEqual([]);
      expect(yield* fs.exists(t.backupsDir)).toBe(false);
    }),
  );

  it.effect("install refuses a build that is not fully tested unless the owner allows it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true });
      for (const label of ["quick-checked", undefined] as const) {
        const asked: string[] = [];
        const { label: _, ...unlabelled } = ownerRun(t, host);
        const error = yield* installNightly(t.incoming, {
          ...unlabelled,
          ...(label ? { label } : {}),
          confirm: (question) => Effect.sync(() => (asked.push(question), `${VERSION} ${label}`)),
        }).pipe(Effect.flip);
        expect(error.message).toContain("fully tested");
        expect(error.message).toContain("--allow-quick-checked");
        expect(error.message).toContain("vp run orbicient:schedule -- run --full");
        expect(asked).toEqual([]);
      }
      expect(events).toEqual([]);
      expect(yield* fs.exists(t.backupsDir)).toBe(false);

      // Allowed, the owner still types the label with the version.
      const asked: string[] = [];
      const typedVersionOnly = yield* installNightly(t.incoming, {
        ...ownerRun(t, host),
        label: "quick-checked",
        allowQuickChecked: true,
        confirm: (question) => Effect.sync(() => (asked.push(question), VERSION)),
      }).pipe(Effect.flip);
      expect(asked[0]).toContain(`${VERSION} quick-checked`);
      expect(typedVersionOnly.message).toContain("not confirmed");
      expect(events).toEqual([]);

      const result = yield* installNightly(t.incoming, {
        ...ownerRun(t, host),
        label: "quick-checked",
        allowQuickChecked: true,
        confirm: () => Effect.succeed(`${VERSION} quick-checked`),
      });
      expect(result.version).toBe(VERSION);
      expect(yield* t.marker(t.target)).toBe("new\n");
    }),
  );

  it.effect.each([true, false])(
    "rotates only verified older backups and idle builds after a successful launch (started %s)",
    (starts) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const t = yield* installFixture();
        const root = path.dirname(t.backupsDir);
        const { host } = fakeHost(t, { quitsAfterChecks: 0, starts });
        const backup = Effect.fn("test.backup")(function* (day: string, verified: boolean) {
          const dir = path.join(t.backupsDir, day + "T10-00-00.000Z");
          yield* t.write(
            path.join(dir, "install.log"),
            verified
              ? "time  VERIFIED. Orbicient Code " +
                  VERSION +
                  " is running. The backup and the previous app are in " +
                  dir +
                  ".\n"
              : "failed\n",
          );
          yield* t.write(
            path.join(dir, "previous", NIGHTLY_APP_NAME, "Contents/marker"),
            "previous",
          );
          yield* t.write(path.join(dir, "userdata/settings.json"), "{}");
          return dir;
        });
        const old = yield* backup("1969-10-01", true);
        const failed = yield* backup("1969-10-02", false);
        const future = yield* backup("2099-10-02", true);
        const build = Effect.fn("test.build")(function* (stamp: string) {
          const version = "0.1.13-nightly." + stamp;
          const dir = path.join(root, "Orbicient-Nightly-" + stamp);
          yield* t.write(
            path.join(dir, "nightly.json"),
            JSON.stringify({
              version,
              commit: "abc",
              label: "quick-checked",
              app: NIGHTLY_APP_NAME,
            }),
          );
          yield* t.write(
            path.join(dir, "app", NIGHTLY_APP_NAME, "Contents/Info.plist"),
            plist(version),
          );
          return dir;
        });
        const older = yield* build("20261218.10");
        const running = yield* build("20261218.11");
        const newer = yield* build("20261219.10");
        const other = yield* build("20261218.12");
        yield* t.write(path.join(other, "notes.txt"), "keep");
        const options = ownerRun(t, {
          ...host,
          runningPids: (app) =>
            app.startsWith(running + "/") ? Effect.succeed([99]) : host.runningPids(app),
        });
        const install = installNightly(t.incoming, options);
        if (starts) {
          const result = yield* install;
          expect(yield* fs.exists(path.join(result.backupDir, "userdata/statev2.sqlite"))).toBe(
            true,
          );
        } else {
          expect((yield* install.pipe(Effect.flip)).message).toContain("restored");
        }
        for (const dir of [old, older]) expect(yield* fs.exists(dir)).toBe(!starts);
        for (const dir of [failed, future, running, newer, other, t.incoming, t.target])
          expect(yield* fs.exists(dir)).toBe(true);
      }),
  );

  it.effect(
    "verifies an independent copy of the closed database when a full backup would not fit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const t = yield* installFixture();
        const { host } = fakeHost(t, { quitsAfterChecks: 0, starts: true, migrates: true });
        const db = path.join(t.dataDir, "statev2.sqlite");
        const { size } = yield* fs.stat(db);
        const freeBytes = () => Effect.succeed(1024 ** 3 + Number(size));
        const result = yield* installNightly(t.incoming, ownerRun(t, { ...host, freeBytes }));
        expect(readThreads(path.join(result.backupDir, "userdata/statev2.sqlite")).rows).toBe(50);
        expect(readThreads(db).rows).toBe(51);
      }),
  );

  it.effect("install verifies the database after a good launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true, migrates: true });

      const result = yield* installNightly(t.incoming, ownerRun(t, host));

      expect(result.version).toBe(VERSION);
      expect(events.filter((event) => event.startsWith("launch"))).toEqual([
        "launch new backup:true rows:50 tables:threads",
      ]);
      expect(yield* t.marker(t.target)).toBe("new\n");
      const log = yield* fs.readFileString(path.join(result.backupDir, "install.log"));
      expect(log).toContain("statev2.sqlite opened cleanly with every table");
      expect(log).toContain("VERIFIED");
    }),
  );

  it.effect("install backs up before swapping and restores on a failed launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 3, starts: false });

      const error = yield* installNightly(t.incoming, ownerRun(t, host)).pipe(Effect.flip);

      expect(error.message).toContain("restored");
      // The new app launched only after a backup existed; the previous app came back after.
      expect(events.filter((event) => event.startsWith("launch"))).toEqual([
        "launch new backup:true rows:50 tables:threads",
        "launch old backup:true rows:50 tables:threads",
      ]);
      expect(yield* t.marker(t.target)).toBe("old\n");
      expect(yield* t.marker(t.incoming)).toBe("new\n");

      const [backup] = yield* fs.readDirectory(t.backupsDir);
      const saved = path.join(t.backupsDir, backup!);
      expect(error.message).toContain(saved);
      const copy = new NodeSqlite.DatabaseSync(path.join(saved, "userdata/statev2.sqlite"), {
        readOnly: true,
      });
      const quickCheck = copy.prepare("PRAGMA quick_check").get();
      const rows = copy.prepare("SELECT count(*) AS n FROM threads").get();
      copy.close();
      expect(quickCheck).toEqual({ quick_check: "ok" });
      expect(rows).toEqual({ n: 50 });
      expect(yield* fs.readFileString(path.join(saved, "userdata/settings.json"))).toBe(
        '{ "theme": "dark" }\n',
      );
      expect(
        yield* fs.readFileString(path.join(saved, "profile/Local Storage/leveldb/000003.log")),
      ).toBe("profile bytes\n");
      expect(yield* fs.readFileString(path.join(saved, "install.log"))).toContain("restored");
    }),
  );

  it.effect("a failed launch restores the backed-up data before reopening the previous app", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: false, migrates: true });

      const error = yield* installNightly(t.incoming, ownerRun(t, host)).pipe(Effect.flip);

      expect(error.message).toContain("restored");
      // The previous app opened on the backed-up data, not on what the new app migrated.
      expect(events.filter((event) => event.startsWith("launch"))).toEqual([
        "launch new backup:true rows:50 tables:threads",
        "launch old backup:true rows:50 tables:threads",
      ]);
      expect(yield* t.marker(t.target)).toBe("old\n");
      expect(readThreads(path.join(t.dataDir, "statev2.sqlite"))).toEqual({
        tables: ["threads"],
        rows: 50,
      });
      expect(yield* fs.readFileString(path.join(t.dataDir, "settings.json"))).toBe(
        '{ "theme": "dark" }\n',
      );
      expect((yield* fs.readDirectory(t.profileDir, { recursive: true })).sort()).toEqual([
        "Local Storage",
        "Local Storage/leveldb",
        "Local Storage/leveldb/000003.log",
      ]);

      // What the failed launch left is kept beside the backup.
      const [backup] = yield* fs.readDirectory(t.backupsDir);
      const saved = path.join(t.backupsDir, backup!);
      expect(readThreads(path.join(saved, "failed-userdata/statev2.sqlite"))).toEqual({
        tables: ["migration_165", "threads"],
        rows: 51,
      });
      expect(yield* fs.readFileString(path.join(saved, "failed-profile/new-app-cache"))).toBe(
        "new\n",
      );
      expect(error.message).toContain(saved);
    }),
  );

  it.effect(
    "if the data restore fails, the previous app is not reopened and the paths are printed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const t = yield* installFixture();
        const { host, events } = fakeHost(t, {
          quitsAfterChecks: 0,
          starts: false,
          migrates: true,
          blocksDataRestore: true,
        });

        const error = yield* installNightly(t.incoming, ownerRun(t, host)).pipe(Effect.flip);

        expect(events.filter((event) => event.startsWith("launch"))).toEqual([
          "launch new backup:true rows:50 tables:threads",
        ]);
        const [backup] = yield* fs.readDirectory(t.backupsDir);
        const saved = path.join(t.backupsDir, backup!);
        expect(error.message).toContain("not reopened");
        expect(error.message).toContain(path.join(saved, "userdata"));
        expect(error.message).toContain(path.join(saved, "profile"));
        expect(error.message).toContain(path.join(saved, "previous", NIGHTLY_APP_NAME));
        expect(error.message).toContain(t.dataDir);
        expect(yield* fs.readFileString(path.join(saved, "install.log"))).toContain("not reopened");
      }),
  );
});
