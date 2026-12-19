// @effect-diagnostics nodeBuiltinImport:off - node:sqlite has no Effect counterpart; the fixture writes a real database.
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { type InstallHost, installNightly } from "./install-nightly.ts";
import { NIGHTLY_APP_NAME } from "./nightly.ts";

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

  const marker = (app: string) => fs.readFileString(path.join(app, "Contents/marker"));
  return { root, dataDir, profileDir, target, incoming, backupsDir, marker, write };
});

type Fixture = Effect.Success<ReturnType<typeof installFixture>>;

/** Processes, launches and startup checks stand in for the real app. */
const fakeHost = (t: Fixture, behaviour: { quitsAfterChecks: number; starts: boolean }) => {
  const events: string[] = [];
  let checks = 0;
  let launched = 0;
  const host: InstallHost = {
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
        events.push(`launch ${(yield* t.marker(app)).trim()} backup:${backedUp}`);
      }).pipe(Effect.orDie),
    started: () => Effect.succeed(behaviour.starts),
    wait: () => Effect.void,
  };
  return { host, events };
};

it.layer(NodeServices.layer)("install nightly", (it) => {
  it.effect("install refuses to run while not started by the owner (no TTY or flag)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 0, starts: true });

      const error = yield* installNightly(t.incoming, {
        owner: false,
        interactive: false,
        target: t.target,
        dataDir: t.dataDir,
        profileDir: t.profileDir,
        backupsDir: t.backupsDir,
        host,
      }).pipe(Effect.flip);

      expect(error.message).toContain("owner");
      expect(events).toEqual([]);
      expect(yield* fs.exists(t.backupsDir)).toBe(false);
      expect(yield* t.marker(t.target)).toBe("old\n");
      expect(yield* t.marker(t.incoming)).toBe("new\n");
    }),
  );

  it.effect("install backs up before swapping and restores on a failed launch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const t = yield* installFixture();
      const { host, events } = fakeHost(t, { quitsAfterChecks: 3, starts: false });

      const error = yield* installNightly(t.incoming, {
        owner: true,
        interactive: false,
        target: t.target,
        dataDir: t.dataDir,
        profileDir: t.profileDir,
        backupsDir: t.backupsDir,
        launchTimeoutMs: 50,
        pollMs: 10,
        host,
      }).pipe(Effect.flip);

      expect(error.message).toContain("restored");
      // The new app launched only after a backup existed; the previous app came back after.
      expect(events.filter((event) => event.startsWith("launch"))).toEqual([
        "launch new backup:true",
        "launch old backup:true",
      ]);
      expect(yield* t.marker(t.target)).toBe("old\n");
      expect(yield* t.marker(t.incoming)).toBe("new\n");

      const [backup] = yield* fs.readDirectory(t.backupsDir);
      const saved = path.join(t.backupsDir, backup!);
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
});
