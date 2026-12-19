import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { applyBranding, loadBrandRules } from "./brand.ts";

const brandFile = new URL("../../orbicient/brand.json", import.meta.url).pathname;

const brandTree = Effect.fn("brandTest.brandTree")(function* (files: Record<string, string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-brand-test-" });
  for (const [name, text] of Object.entries(files)) {
    yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true });
    yield* fs.writeFileString(path.join(root, name), text);
  }
  const report = yield* applyBranding(root, yield* loadBrandRules(brandFile));
  const after: Record<string, string> = {};
  for (const name of Object.keys(files))
    after[name] = yield* fs.readFileString(path.join(root, name));
  return { after, report };
});

describe("applyBranding", () => {
  it.effect("swaps the product name in interface text and keeps T3 identifiers", () =>
    Effect.gen(function* () {
      const { after, report } = yield* brandTree({
        "apps/web/src/components/OpenButton.tsx":
          "const T3ProjectFile = load();\nexport const label = gt`Open T3 Code`;\n",
      });
      expect(after["apps/web/src/components/OpenButton.tsx"]).toBe(
        "const T3ProjectFile = load();\nexport const label = gt`Open Orbicient Code`;\n",
      );
      expect(report.changed).toEqual(["apps/web/src/components/OpenButton.tsx"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("an in front of Orbicient", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "apps/server/src/mcp/describe.ts":
          'const a = "Open a T3 thread.";\nconst b = "A T3 Code server is running.";\nconst c = "Forget a T3 Connect device.";\n',
      });
      expect(after["apps/server/src/mcp/describe.ts"]).toBe(
        'const a = "Open an Orbicient thread.";\nconst b = "An Orbicient Code server is running.";\nconst c = "Forget a Connect device.";\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the company name T3 Tools", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "apps/desktop/src/window/DesktopFrontendPages.ts":
          'const a = msg("Use at your own risk. T3 Tools’ liability is limited.");\nconst b = "Run T3 tools here.";\n',
        "apps/desktop/src/i18n/translations/fr.json":
          '{\n  "a1": "La responsabilité de T3 Tools est limitée."\n}\n',
      });
      expect(after["apps/desktop/src/window/DesktopFrontendPages.ts"]).toBe(
        'const a = msg("Use at your own risk. T3 Tools’ liability is limited.");\nconst b = "Run Orbicient tools here.";\n',
      );
      expect(after["apps/desktop/src/i18n/translations/fr.json"]).toBe(
        '{\n  "a1": "La responsabilité de T3 Tools est limitée."\n}\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("French elides before Orbicient", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "apps/web/src/i18n/translations/fr.json":
          '{\n  "a1": "Ouvrir de T3 Code",\n  "a2": "Activer de T3 Connect",\n  "a3": "Plus récent que T3 Code"\n}\n',
        "apps/web/src/i18n/translations/es.json": '{\n  "a1": "Abrir de T3 Code"\n}\n',
      });
      expect(after["apps/web/src/i18n/translations/fr.json"]).toBe(
        '{\n  "a1": "Ouvrir d’Orbicient Code",\n  "a2": "Activer de Connect",\n  "a3": "Plus récent qu’Orbicient Code"\n}\n',
      );
      expect(after["apps/web/src/i18n/translations/es.json"]).toBe(
        '{\n  "a1": "Abrir de Orbicient Code"\n}\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("docs name the orbicient command, its home, tools and skills", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "docs/user/cli.md":
          "Run `t3 up` on a T3 Code host, or `t3 --help`. State lives in `~/.t3/userdata` (`T3CODE_HOME`).\nAgents call `t3_thread_launch`; copy the `t3-workflows` skill. A T3 terminal opens in T3.\nT3 keeps `T3-Mode-Limit`, T3 Tools, `T3CODE_TERMINAL_SHELL` and `t3.json`.\n",
        ".agents/skills/test-t3-app/SKILL.md": "name: test-t3-app\nUse T3's Browser panel.\n",
      });
      expect(after["docs/user/cli.md"]).toBe(
        "Run `orbicient up` on an Orbicient Code host, or `orbicient --help`. State lives in `~/.orbicient/userdata` (`ORBICIENT_HOME`).\nAgents call `orbicient_thread_launch`; copy the `orbicient-workflows` skill. An Orbicient terminal opens in Orbicient.\nOrbicient keeps `T3-Mode-Limit`, T3 Tools, `T3CODE_TERMINAL_SHELL` and `t3.json`.\n",
      );
      expect(after[".agents/skills/test-t3-app/SKILL.md"]).toBe(
        "name: test-app\nUse Orbicient's Browser panel.\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("interface copy names the orbicient command and the Orbicient team", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "packages/client-runtime/src/state/server.ts":
          'msg`The t3@${{ version }} update failed.`;\nmsg("Feedback for the T3 team");\nmsg("t3 command");\n',
        "apps/web/src/i18n/translations/de.json":
          '{\n  "a1": ["Das Update auf t3@", ["version"], " ist fehlgeschlagen."],\n  "a2": "Feedback für das T3-Team",\n  "a3": "t3 konnte nicht installiert werden",\n  "a4": "Die Haftung von T3 Tools ist beschränkt.",\n  "a5": {"t": "code", "c": "t3"}\n}\n',
      });
      expect(after["packages/client-runtime/src/state/server.ts"]).toBe(
        'msg`The orbicient@${{ version }} update failed.`;\nmsg("Feedback for the Orbicient team");\nmsg("orbicient command");\n',
      );
      expect(after["apps/web/src/i18n/translations/de.json"]).toBe(
        '{\n  "a1": ["Das Update auf orbicient@", ["version"], " ist fehlgeschlagen."],\n  "a2": "Feedback für das Orbicient-Team",\n  "a3": "orbicient konnte nicht installiert werden",\n  "a4": "Die Haftung von T3 Tools ist beschränkt.",\n  "a5": {"t": "code", "c": "orbicient"}\n}\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("identity swaps only in listed files", () =>
    Effect.gen(function* () {
      const { after, report } = yield* brandTree({
        "apps/desktop/scripts/electron-launcher.mjs":
          'const APP_BUNDLE_ID = isDevelopment\n  ? `com.t3tools.t3code.dev.${suffix}`\n  : "com.t3tools.t3code";\nconst APP_PROTOCOL_SCHEMES = isDevelopment ? ["t3code-dev"] : ["t3code"];\n',
        "infra/notes.txt": "Bundle id: com.t3tools.t3code\n",
      });
      expect(after["apps/desktop/scripts/electron-launcher.mjs"]).toBe(
        'const APP_BUNDLE_ID = isDevelopment\n  ? `com.orbicient.code.dev.${suffix}`\n  : "com.orbicient.code";\nconst APP_PROTOCOL_SCHEMES = isDevelopment ? ["orbicient-dev"] : ["orbicient"];\n',
      );
      expect(after["infra/notes.txt"]).toBe("Bundle id: com.t3tools.t3code\n");
      expect(report.changed).toEqual(["apps/desktop/scripts/electron-launcher.mjs"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("identity swaps match whole names only", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-brand-test-" });
      const file = path.join(root, "apps/server/src/config.ts");
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(
        file,
        'read("T3CODE_PORT", env.T3CODE_PORT, "T3CODE_PORT_OFFSET", "VITE_T3CODE_PORT");\nconst tool = "mcp__t3-code__html_render";\n',
      );
      const report = yield* applyBranding(root, {
        copyPaths: [],
        copyRules: [],
        identity: [
          {
            paths: ["apps/**"],
            swaps: [
              ["T3CODE_PORT", "ORBICIENT_PORT"],
              ["mcp__t3-code__", "mcp__orbicient__"],
            ],
          },
        ],
        exceptions: { paths: [], patterns: [] },
      });
      expect(yield* fs.readFileString(file)).toBe(
        'read("ORBICIENT_PORT", env.ORBICIENT_PORT, "T3CODE_PORT_OFFSET", "VITE_T3CODE_PORT");\nconst tool = "mcp__orbicient__html_render";\n',
      );
      expect(report.unusedIdentity).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("names that may follow an underscore are swapped inside qualified names", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-brand-test-" });
      const file = path.join(root, "apps/server/src/tools.ts");
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(
        file,
        'const a = ["t3_thread_read", "mcp__orbicient__t3_thread_read", "thread_1_t3_thread_read"];\nconst b = ["xt3_thread_read", "t3_thread_reader", "VITE_T3CODE_PORT"];\n',
      );
      yield* applyBranding(root, {
        copyPaths: [],
        copyRules: [],
        identity: [
          {
            paths: ["apps/**"],
            afterUnderscore: true,
            swaps: [["t3_thread_read", "orbicient_thread_read"]],
          },
          { paths: ["apps/**"], swaps: [["T3CODE_PORT", "ORBICIENT_PORT"]] },
        ],
        exceptions: { paths: [], patterns: [] },
      });
      expect(yield* fs.readFileString(file)).toBe(
        'const a = ["orbicient_thread_read", "mcp__orbicient__orbicient_thread_read", "thread_1_orbicient_thread_read"];\nconst b = ["xt3_thread_read", "t3_thread_reader", "VITE_T3CODE_PORT"];\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("identity rules skip the files they exclude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "orbicient-brand-test-" });
      const files = {
        "apps/server/src/adapter.ts": 'const server = "t3-code";\n',
        "packages/shared/src/themePalettes.ts": 'const theme = "t3-code";\n',
      };
      for (const [name, text] of Object.entries(files)) {
        yield* fs.makeDirectory(path.dirname(path.join(root, name)), { recursive: true });
        yield* fs.writeFileString(path.join(root, name), text);
      }
      yield* applyBranding(root, {
        copyPaths: [],
        copyRules: [],
        identity: [
          {
            paths: ["apps/**", "packages/**"],
            exclude: ["packages/shared/src/theme*.ts"],
            swaps: [["t3-code", "orbicient"]],
          },
        ],
        exceptions: { paths: [], patterns: [] },
      });
      expect(yield* fs.readFileString(path.join(root, "apps/server/src/adapter.ts"))).toBe(
        'const server = "orbicient";\n',
      );
      expect(
        yield* fs.readFileString(path.join(root, "packages/shared/src/themePalettes.ts")),
      ).toBe('const theme = "t3-code";\n');
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("exceptions are never touched", () =>
    Effect.gen(function* () {
      const migration = 'export const note = "Imported from T3 Code";\n';
      const reader =
        'const names = isDev\n  ? { current: "t3code-dev", legacy: "T3 Code (Dev)" }\n  : { current: "t3code-v2", legacy: "T3 Code (Alpha)" };\nconst title = "T3 Code";\n';
      const { after, report } = yield* brandTree({
        "apps/server/src/persistence/Migrations/042_Import.ts": migration,
        "apps/desktop/src/app/DesktopUserData.ts": reader,
      });
      expect(after["apps/server/src/persistence/Migrations/042_Import.ts"]).toBe(migration);
      expect(after["apps/desktop/src/app/DesktopUserData.ts"]).toBe(
        'const names = isDev\n  ? { current: "orbicient-dev", legacy: "T3 Code (Dev)" }\n  : { current: "orbicient", legacy: "T3 Code (Alpha)" };\nconst title = "Orbicient Code";\n',
      );
      expect(report.changed).toEqual(["apps/desktop/src/app/DesktopUserData.ts"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
