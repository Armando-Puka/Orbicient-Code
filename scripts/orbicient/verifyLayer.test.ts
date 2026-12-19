import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { CATALOG_DIR, generateCatalogsStandIn, layerFixture } from "./layerFixture.ts";
import { touchesLayer, verifyLayer } from "./verifyLayer.ts";

it.layer(NodeServices.layer)("verify layer", (it) => {
  it.effect("verify passes when the tree equals T3 parent plus layer", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, layered } = yield* t.sample();

      const result = yield* verifyLayer(layered, { repo: dir });

      expect(result).toMatchObject({ layered: true, equal: true, differences: [] });
      expect(yield* t.worktrees(dir)).toBe(1);
    }),
  );

  it.effect("verify lists a hand edit not in the layer", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.write(dir, "src/other.ts", "other, edited by hand\n");
      yield* t.write(dir, "src/stray.ts", "stray\n");
      yield* t.git(dir, "add", "-A");
      // A later single-parent commit still verifies against the nearest sync's T3 parent.
      yield* t.git(dir, "commit", "-q", "-m", "hand edit");

      const result = yield* verifyLayer("HEAD", { repo: dir });

      expect(result.layered).toBe(true);
      expect(result.equal).toBe(false);
      expect(result.differences).toEqual([
        "src/other.ts: differs from T3 parent + layer",
        "src/stray.ts: not in T3 parent + layer",
      ]);
      expect(yield* t.worktrees(dir)).toBe(1);
    }),
  );

  it.effect("a patch whose context moved but still applies is caught by verify", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, layered } = yield* t.movedContext();

      const result = yield* verifyLayer(layered, { repo: dir });

      expect(result.equal).toBe(false);
      expect(result.differences).toEqual([
        "patch m.patch: context moved; refresh and re-check this patch",
      ]);
    }),
  );

  it.effect("reports a commit with no sync behind it as not layered", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.git(dir, "checkout", "-q", "--orphan", "plain");
      yield* t.git(dir, "commit", "-q", "-m", "plain");

      const result = yield* verifyLayer("HEAD", { repo: dir });

      expect(result.layered).toBe(false);
      expect(result.equal).toBe(false);
      expect(yield* t.worktrees(dir)).toBe(1);
    }),
  );

  it.effect("a pull request merge is not taken for a sync", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, t3 } = yield* t.sample();
      const main = yield* t.git(dir, "rev-parse", "HEAD");
      yield* t.git(dir, "checkout", "-q", "-b", "feature");
      yield* t.write(dir, "src/other.ts", "other, from a pull request\n");
      yield* t.git(dir, "commit", "-qam", "feature");
      yield* t.git(dir, "checkout", "-q", "main");
      yield* t.git(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #1", "feature");
      expect(yield* t.git(dir, "rev-parse", "HEAD^1")).toBe(main);

      const result = yield* verifyLayer("HEAD", { repo: dir });

      expect(result).toMatchObject({ layered: true, t3Parent: t3, equal: false });
      expect(result.differences).toEqual(["src/other.ts: differs from T3 parent + layer"]);
    }),
  );

  it.effect("a commit with the trailer is the sync point", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      // T3 shipping its own orbicient/ folder does not hide the sync.
      const { dir, t3, layered } = yield* t.repo({
        upstream: [{ "a.ts": "a\n", "orbicient/notes.md": "T3's own folder\n" }],
        layer: {},
        tree: { "a.ts": "a\n" },
      });

      const result = yield* verifyLayer("HEAD", { repo: dir });

      expect(yield* t.git(dir, "rev-parse", "HEAD")).toBe(layered);
      expect(result).toMatchObject({ layered: true, t3Parent: t3, equal: true, differences: [] });
    }),
  );

  it.effect("a PR merge without the trailer is skipped", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, t3 } = yield* t.sample();
      // A stale branch from before the layer: its tip has no orbicient/ folder either.
      yield* t.git(dir, "checkout", "-q", "--orphan", "stale");
      yield* t.git(dir, "rm", "-rqf", ".");
      yield* t.write(dir, "src/other.ts", "stale\n");
      yield* t.git(dir, "add", "-A");
      yield* t.git(dir, "commit", "-qm", "stale work");
      yield* t.git(dir, "checkout", "-q", "main");
      const merge = ["merge", "-q", "-s", "ours", "--allow-unrelated-histories", "--no-ff"];
      yield* t.git(dir, ...merge, "-m", "Merge pull request #7", "stale");

      const result = yield* verifyLayer("HEAD", { repo: dir });

      expect(result).toMatchObject({ layered: true, t3Parent: t3, equal: true, differences: [] });
    }),
  );

  it.effect("a trailer that does not match the second parent is rejected", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.repo({
        upstream: [{ "a.ts": "a\n" }],
        layer: {},
        tree: { "a.ts": "a\n" },
        trailer: ({ previous }) => previous,
      });

      const error = yield* Effect.flip(verifyLayer("HEAD", { repo: dir }));
      expect(error.message).toContain("does not match its second parent");
    }),
  );

  it.effect("verify regenerates the catalogs before comparing", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, layered } = yield* t.catalogs();
      const options = { repo: dir, generateCatalogs: generateCatalogsStandIn };

      expect(yield* verifyLayer(layered, options)).toMatchObject({ equal: true, differences: [] });

      yield* t.write(dir, CATALOG_DIR + "en.json", '{\n  "Hello": "Hello"\n}\n');
      yield* t.git(dir, "commit", "-qam", "stale English catalog");
      expect((yield* verifyLayer("HEAD", options)).differences).toEqual([
        CATALOG_DIR + "en.json: differs from T3 parent + layer",
      ]);
      expect(yield* t.worktrees(dir)).toBe(1);
      expect(yield* t.exists(dir, "node_modules/.keep")).toBe(true);
    }),
  );

  it.effect("verify catches a hand edit to a locale catalog value", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.catalogs();
      const fr = (yield* t.read(dir, CATALOG_DIR + "fr.json")).replace("Bonjour", "Salut");
      yield* t.write(dir, CATALOG_DIR + "fr.json", fr);
      yield* t.git(dir, "commit", "-qam", "hand edit");

      const result = yield* verifyLayer("HEAD", {
        repo: dir,
        generateCatalogs: generateCatalogsStandIn,
      });

      expect(result.differences).toEqual([CATALOG_DIR + "fr.json: differs from T3 parent + layer"]);
    }),
  );

  it.effect("verify asks to install dependencies first when the checkout has none", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir, layered } = yield* t.sample();
      yield* t.git(dir, "clean", "-qfdX");

      const failure = yield* verifyLayer(layered, { repo: dir }).pipe(Effect.flip);

      expect(failure.message).toContain("install dependencies first");
      expect(yield* t.worktrees(dir)).toBe(1);
    }),
  );

  it.effect("a merge from before the layer existed is not a sync", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.repo({
        upstream: [{ "a.ts": "a\n" }],
        layer: {},
        tree: { "a.ts": "a\n" },
      });
      yield* t.git(dir, "checkout", "-q", "--orphan", "old");
      yield* t.git(dir, "rm", "-rqf", ".");
      yield* t.write(dir, "a.ts", "old\n");
      yield* t.git(dir, "add", "-A");
      yield* t.git(dir, "commit", "-qm", "old main");
      yield* t.git(dir, "checkout", "-q", "-b", "topic");
      yield* t.write(dir, "a.ts", "topic\n");
      yield* t.git(dir, "commit", "-qam", "topic");
      yield* t.git(dir, "checkout", "-q", "old");
      yield* t.git(dir, "merge", "-q", "--no-ff", "-m", "Merge pull request #6", "topic");

      expect(yield* verifyLayer("HEAD", { repo: dir })).toMatchObject({ layered: false });
    }),
  );

  it.effect("a change touches the layer when a layer step writes its path", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.repo({
        upstream: [{ "config/app.json": "{}\n", "legacy/a.ts": "a\n", "README.md": "readme\n" }],
        layer: {
          removePaths: ["legacy"],
          files: { "tools/guard.sh": "guard\n" },
          series: ["config.patch"],
          patches: {
            "config.patch": yield* t.patch({ "config/app.json": ["{}\n", '{ "a": 1 }\n'] }),
          },
        },
        tree: {
          "config/app.json": '{ "a": 1 }\n',
          "tools/guard.sh": "guard\n",
          "README.md": "readme\n",
        },
      });
      const touches = (...files: string[]) => touchesLayer(dir, files);

      expect(yield* touches("orbicient/patches/series")).toBe(true);
      expect(yield* touches("legacy/a.ts")).toBe(true);
      expect(yield* touches("tools/guard.sh")).toBe(true);
      expect(yield* touches("config/app.json")).toBe(true);
      expect(yield* touches("src/branded.ts")).toBe(true);
      expect(yield* touches("README.md", "docs/guide.md")).toBe(false);
    }),
  );

  it.effect("removes the temporary worktree when the build fails", () =>
    Effect.gen(function* () {
      const t = yield* layerFixture();
      const { dir } = yield* t.sample();
      yield* t.git(dir, "rm", "-q", "orbicient/patches/0002-second.patch");
      yield* t.git(dir, "commit", "-q", "-m", "lose a patch");

      const failure = yield* verifyLayer("HEAD", { repo: dir }).pipe(Effect.flip);

      expect(failure.message).toContain("0002-second.patch");
      expect(yield* t.worktrees(dir)).toBe(1);
    }),
  );
});
