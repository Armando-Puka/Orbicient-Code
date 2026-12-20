import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { CATALOG_DIR, generateCatalogsStandIn, layerFixture } from "./layerFixture.ts";
import { refreshLayer } from "./refreshLayer.ts";
import { verifyLayer } from "./verifyLayer.ts";

it.layer(NodeServices.layer)("refresh layer", (it) => {
  it.effect("refresh turns a hand edit into the owning patch", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      const firstBefore = yield* t.read(dir, "orbicient/patches/0001-first.patch");
      const edited = "// Orbicient Code\none\ntwo\ntwo and a half\nTHREE\nfour\n";
      yield* t.write(dir, "src/app.ts", edited);

      const report = yield* refreshLayer({ repo: dir });

      expect(report).toEqual({
        ownFiles: [],
        patches: [{ name: "0002-second.patch", files: ["src/app.ts"] }],
        unowned: [],
        newPatch: undefined,
        dropped: [],
      });
      expect(yield* t.read(dir, "orbicient/patches/0001-first.patch")).toBe(firstBefore);
      expect(yield* t.read(dir, "orbicient/patches/0002-second.patch")).toContain("+four");
      expect(yield* t.read(dir, "orbicient/patches/series")).toBe(
        "0001-first.patch\n0002-second.patch\n",
      );
      expect(yield* t.read(dir, "src/app.ts")).toBe(edited);
      expect(yield* t.git(dir, "diff", "--cached", "--name-only")).toBe("");
      expect(yield* t.worktrees(dir)).toBe(1);

      yield* t.git(dir, "commit", "-qam", "refreshed");
      expect(yield* verifyLayer("HEAD", { repo: dir })).toMatchObject({
        equal: true,
        differences: [],
      });
    }),
  );

  it.effect("refresh copies an edited own file back into the layer", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.write(dir, "src/guard.ts", "guard, edited\n");

      const report = yield* refreshLayer({ repo: dir });

      expect(report).toMatchObject({ ownFiles: ["src/guard.ts"], patches: [], unowned: [] });
      expect(yield* t.read(dir, "orbicient/files/src/guard.ts")).toBe("guard, edited\n");
    }),
  );

  it.effect("refresh lists an unowned change and appends it as a new patch when asked", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.write(dir, "src/other.ts", "other, Orbicient's way\n");

      const listed = yield* refreshLayer({ repo: dir });
      expect(listed).toMatchObject({ unowned: ["src/other.ts"], newPatch: undefined });
      expect(yield* t.exists(dir, "orbicient/patches/0003-other.patch")).toBe(false);

      const appended = yield* refreshLayer({ repo: dir, newPatch: "0003-other.patch" });
      expect(appended).toMatchObject({ unowned: ["src/other.ts"], newPatch: "0003-other.patch" });
      expect(yield* t.read(dir, "orbicient/patches/series")).toBe(
        "0001-first.patch\n0002-second.patch\n0003-other.patch\n",
      );

      yield* t.git(dir, "add", "-A");
      yield* t.git(dir, "commit", "-qm", "refreshed");
      expect(yield* verifyLayer("HEAD", { repo: dir })).toMatchObject({ equal: true });
    }),
  );

  it.effect("refresh rewrites a patch whose context moved so verify passes again", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.movedContext();

      const report = yield* refreshLayer({ repo: dir });

      expect(report.patches).toEqual([{ name: "m.patch", files: [] }]);
      yield* t.git(dir, "commit", "-qam", "refreshed");
      expect(yield* verifyLayer("HEAD", { repo: dir })).toMatchObject({
        equal: true,
        differences: [],
      });
    }),
  );

  it.effect("refresh routes a hand edit to a locale catalog", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.catalogs();
      const options = { repo: dir, generateCatalogs: generateCatalogsStandIn };
      const fr = (yield* t.read(dir, CATALOG_DIR + "fr.json")).replace("Bonjour", "Salut");
      yield* t.write(dir, CATALOG_DIR + "fr.json", fr);

      const report = yield* refreshLayer(options);

      expect(report.patches).toEqual([
        { name: "0001-bye.patch", files: [CATALOG_DIR + "fr.json"] },
      ]);
      expect(yield* t.read(dir, "orbicient/patches/0001-bye.patch")).toContain(
        '+  "Hello": "Salut"',
      );
      yield* t.git(dir, "commit", "-qam", "refreshed");
      expect(yield* verifyLayer("HEAD", options)).toMatchObject({ equal: true, differences: [] });
    }),
  );

  it.effect("refresh sees a same-size edit made in the same instant as the index", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const file = path.join(dir, "src/app.ts");
      const index = path.join(dir, ".git/index");
      // Seconds since the epoch: a fixed past instant for the file and the index alike.
      const instant = 1_700_000_000;
      // A repair agent can write within the second git last stamped the file; ctime cannot be
      // set back, so it is ignored here to stand in for "the same second".
      yield* t.git(dir, "config", "core.trustctime", "false");
      yield* fs.utimes(file, instant, instant);
      yield* t.git(dir, "update-index", "--refresh");
      yield* fs.utimes(index, instant, instant);
      const body = yield* fs.readFileString(file);
      yield* fs.writeFileString(file, body.replace("THREE", "Three"));
      yield* fs.utimes(file, instant, instant);

      const report = yield* refreshLayer({ repo: dir });

      expect(report.patches).toEqual([{ name: "0002-second.patch", files: ["src/app.ts"] }]);
    }),
  );

  it.effect("a hand edit that undoes a patch drops it from the series", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.write(dir, "src/app.ts", "// Orbicient Code\none\ntwo\ntwo and a half\nthree\n");

      const report = yield* refreshLayer({ repo: dir });

      expect(report).toMatchObject({ patches: [], dropped: ["0002-second.patch"] });
      expect(yield* t.exists(dir, "orbicient/patches/0002-second.patch")).toBe(false);
      expect(yield* t.read(dir, "orbicient/patches/series")).toBe("0001-first.patch\n");
      yield* t.git(dir, "commit", "-qam", "refreshed");
      expect(yield* verifyLayer("HEAD", { repo: dir })).toMatchObject({
        equal: true,
        differences: [],
      });
    }),
  );
});
