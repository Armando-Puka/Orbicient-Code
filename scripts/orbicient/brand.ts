// oxlint-disable effecttsgo/node-builtin-import -- Effect's Path has no glob matcher; node:path's matchesGlob is the one the rules use.
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { type Catalog, rekeyCatalogs } from "./rekeyCatalogs.ts";

const CopyRule = Schema.Struct({
  pattern: Schema.String,
  flags: Schema.optionalKey(Schema.String),
  replacement: Schema.String,
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  exclude: Schema.optionalKey(Schema.Array(Schema.String)),
});

const IdentityRule = Schema.Struct({
  paths: Schema.Array(Schema.String),
  /** The names may follow an underscore separator, as tool ids do in `mcp__server__tool`. */
  afterUnderscore: Schema.optionalKey(Schema.Boolean),
  exclude: Schema.optionalKey(Schema.Array(Schema.String)),
  swaps: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
});

export const BrandRules = Schema.Struct({
  copyPaths: Schema.Array(Schema.String),
  copyRules: Schema.Array(CopyRule),
  identity: Schema.Array(IdentityRule),
  exceptions: Schema.Struct({
    paths: Schema.Array(Schema.String),
    patterns: Schema.Array(Schema.String),
  }),
});
export type BrandRules = typeof BrandRules.Type;

const decodeBrandRules = Schema.decodeEffect(Schema.fromJsonString(BrandRules));

export const loadBrandRules = Effect.fn("brand.loadRules")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* decodeBrandRules(yield* fs.readFileString(file));
});

export const matchesAny = (file: string, globs: ReadonlyArray<string>) =>
  globs.some((glob) => NodePath.matchesGlob(file, glob));

const globalRegExp = (pattern: string, flags = "") =>
  new RegExp(pattern, flags.includes("g") ? flags : flags + "g");

function compile(rules: BrandRules) {
  return {
    copy: rules.copyRules.map((rule) => ({
      regex: globalRegExp(rule.pattern, rule.flags),
      replacement: rule.replacement,
      paths: rule.paths ?? rules.copyPaths,
      exclude: rule.exclude ?? [],
    })),
    identity: rules.identity.map((rule) => ({
      paths: rule.paths,
      exclude: rule.exclude ?? [],
      swaps: rule.swaps.map(([from, to]) => ({
        from,
        to,
        regex: wholeName(from, rule.afterUnderscore ?? false),
        hits: 0,
      })),
    })),
    protectedText: rules.exceptions.patterns.map((pattern) => globalRegExp(pattern)),
  };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// An identity name is swapped only where it stands alone: a `from` that starts or ends with a
// letter or digit is not swapped inside a longer identifier (T3CODE_PORT in T3CODE_PORT_OFFSET).
function wholeName(from: string, afterUnderscore: boolean) {
  const glue = afterUnderscore ? "A-Za-z0-9" : "A-Za-z0-9_";
  const before = /^[A-Za-z0-9]/.test(from) ? `(?<![${glue}])` : "";
  const after = /[A-Za-z0-9]$/.test(from) ? "(?![A-Za-z0-9_])" : "";
  return new RegExp(before + escapeRegExp(from) + after, "g");
}

// Protected text is lifted out before any swap and put back after, so no rule can reach into it.
function swapOutside(
  text: string,
  protectedText: ReadonlyArray<RegExp>,
  swap: (text: string) => string,
) {
  const held: Array<string> = [];
  let masked = text;
  for (const pattern of protectedText)
    masked = masked.replace(pattern, (match) => `\uE000${held.push(match) - 1}\uE001`);
  return swap(masked).replace(/\uE000(\d+)\uE001/gu, (_, index: string) => held[Number(index)]!);
}

const listFiles = Effect.fn("brand.listFiles")(function* (
  root: string,
  skip: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: Array<string> = [];
  const pending = [""];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    for (const name of yield* fs.readDirectory(path.join(root, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      const info = yield* fs.stat(path.join(root, rel));
      if (info.type === "Directory") {
        if (!matchesAny(`${rel}/_`, skip)) pending.push(rel);
      } else if (info.type === "File" && !matchesAny(rel, skip)) files.push(rel);
    }
  }
  files.sort();
  return files;
});

/**
 * Swaps the product name in what the owner sees and the machine identity in the files listed
 * for it, on the upstream tree. Everything else, and anything an exception names, stays as upstream wrote it.
 */
export const applyBranding = Effect.fn("brand.apply")(function* (
  treeDir: string,
  rules: BrandRules,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const compiled = compile(rules);
  const changed: Array<string> = [];
  for (const file of yield* listFiles(treeDir, rules.exceptions.paths)) {
    const copy = compiled.copy.filter(
      (rule) => matchesAny(file, rule.paths) && !matchesAny(file, rule.exclude),
    );
    const identity = compiled.identity.filter(
      (rule) => matchesAny(file, rule.paths) && !matchesAny(file, rule.exclude),
    );
    if (copy.length === 0 && identity.length === 0) continue;
    const before = yield* fs.readFileString(path.join(treeDir, file));
    if (before.includes("\0")) continue;
    const after = swapOutside(before, compiled.protectedText, (text) => {
      let next = text;
      for (const swap of identity.flatMap((rule) => rule.swaps)) {
        const swapped = next.replace(swap.regex, () => swap.to);
        if (swapped === next) continue;
        swap.hits += 1;
        next = swapped;
      }
      for (const rule of copy) next = next.replace(rule.regex, rule.replacement);
      return next;
    });
    if (after === before) continue;
    yield* fs.writeFileString(path.join(treeDir, file), after);
    changed.push(file);
  }
  const unusedIdentity = compiled.identity.flatMap((rule) =>
    rule.swaps.filter((swap) => swap.hits === 0).map(({ from }) => ({ paths: rule.paths, from })),
  );
  return { changed, unusedIdentity };
});
export type BrandReport = Effect.Success<ReturnType<typeof applyBranding>>;

/**
 * Brands a line of text that has no file of its own, such as a test name, with the copy rules
 * that apply wherever copy is branded: rules scoped to their own paths are left out.
 */
export const brandText = (rules: BrandRules, text: string) => {
  const compiled = compile({
    ...rules,
    copyRules: rules.copyRules.filter((rule) => rule.paths === undefined),
  });
  return swapOutside(text, compiled.protectedText, (masked) =>
    compiled.copy.reduce((next, rule) => next.replace(rule.regex, rule.replacement), masked),
  );
};

const run = Effect.fn("brand.run")(function* (
  cwd: string,
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, args, { cwd, stdin: "ignore" }),
      );
      const [stderr, exit] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
          Stream.runDrain(handle.stdout),
        ],
        { concurrency: "unbounded" },
      );
      if (exit !== 0)
        return yield* Effect.fail(
          `${command} ${args.join(" ")} failed in ${cwd}: ${stderr.trim()}`,
        );
    }),
  );
});

const encodeSpecifier = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

/**
 * Formats tree-relative `files` with the formatter installed in the tree, which verify and refresh
 * link from the calling checkout, and the settings of that checkout's vite config (`config`), so
 * branded lines that grew past the line width are rewrapped alike in every build.
 */
export const formatFiles = Effect.fn("brand.formatFiles")(function* (
  treeDir: string,
  files: ReadonlyArray<string>,
  config: string,
) {
  if (files.length === 0) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const treeConfig = path.join(treeDir, "vite.config.ts");
  // Before the patches run, the tree's own config can import files the removals deleted.
  const own = (yield* fs.exists(treeConfig)) ? yield* fs.readFile(treeConfig) : undefined;
  const specifier = yield* encodeSpecifier(config);
  yield* Effect.acquireUseRelease(
    fs.writeFileString(treeConfig, `export { default } from ${specifier};\n`),
    () =>
      run(treeDir, path.join(treeDir, "node_modules/.bin/vp"), [
        "fmt",
        "--no-error-on-unmatched-pattern",
        ...files,
      ]),
    () =>
      (own === undefined ? fs.remove(treeConfig) : fs.writeFile(treeConfig, own)).pipe(
        Effect.orDie,
      ),
  );
});

const CATALOG_APPS = ["web", "mobile", "desktop"];
const decodeCatalog = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeCatalog = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/**
 * Regenerates each app's translation catalogs after applyBranding changed source strings, and
 * carries every translation to its new key. Needs the tree's dependencies installed (gt, vp).
 * applyBranding has already branded the old catalogs in place, so old and new English are equal.
 * Orbicient's own strings take their translations from `<layerDir>/orbicient/translations/<app>`.
 */
export const regenerateCatalogs = Effect.fn("brand.regenerateCatalogs")(function* (
  treeDir: string,
  layerDir?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readCatalogs = Effect.fn("brand.readCatalogs")(function* (dir: string) {
    const catalogs: Record<string, Catalog> = {};
    for (const name of yield* fs.readDirectory(dir)) {
      if (name.endsWith(".json"))
        catalogs[name.slice(0, -".json".length)] = yield* decodeCatalog(
          yield* fs.readFileString(path.join(dir, name)),
        );
    }
    return catalogs;
  });
  const written: Array<string> = [];
  const apps: Array<{ app: string; rekeyed: number; carried: Record<string, number> }> = [];
  for (const app of CATALOG_APPS) {
    const dir = path.join(treeDir, "apps", app, "src/i18n/translations");
    if (!(yield* fs.exists(dir))) continue;
    const { en: oldEn = {}, ...oldLocales } = yield* readCatalogs(dir);
    yield* run(path.join(treeDir, "apps", app), "vp", ["run", "i18n:generate"]);
    const { en: newEn = {}, ...newLocales } = yield* readCatalogs(dir);
    const overlayDir =
      layerDir === undefined ? undefined : path.join(layerDir, "orbicient/translations", app);
    const overlay =
      overlayDir !== undefined && (yield* fs.exists(overlayDir))
        ? yield* readCatalogs(overlayDir)
        : undefined;
    const result = rekeyCatalogs({ oldEn, newEn, oldLocales, newLocales, overlay });
    if (result.unmatched.length > 0)
      return yield* Effect.fail(
        `${app}: new catalog keys without a unique old match: ${result.unmatched.map((entry) => entry.key).join(", ")}`,
      );
    if (result.staleOverlay.length > 0)
      return yield* Effect.fail(
        `${app}: orbicient/translations keys the source no longer has: ${result.staleOverlay.join(", ")}`,
      );
    for (const [locale, catalog] of Object.entries(result.locales)) {
      const file = path.join(dir, `${locale}.json`);
      yield* fs.writeFileString(file, `${yield* encodeCatalog(catalog)}\n`);
      written.push(file);
    }
    written.push(path.join(dir, "en.json"));
    apps.push({ app, rekeyed: result.rekeyed, carried: result.carried });
  }
  // Relative paths: formatter overrides miss absolute ones when the tree sits behind a symlink,
  // as macOS's /var temporary folders do.
  if (written.length > 0)
    yield* run(treeDir, "vp", ["fmt", ...written.map((file) => path.relative(treeDir, file))]);
  return apps;
});
