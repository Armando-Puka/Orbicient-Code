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

  it.effect(
    "code strings say Orbicient where T3 meant the app; comments and T3's internal names stay",
    () =>
      Effect.gen(function* () {
        const { after } = yield* brandTree({
          "apps/server/src/preview/PreviewBrowser.ts": [
            "// T3 keeps one browser per server.",
            "return `T3 could not install its headless browser: ${detail}`;",
            'return "T3\'s headless browser is not available.";',
            '"Could not prepare the listener. Restart T3 and retry."',
            'const HEAD_MARK_TRAILER = "T3-Head-Moved-At";',
            "const script = `Add-Type -Name Power -Namespace T3 -PassThru`;",
            "const api = { T3: { ...t3, workflow } };",
            'const theme = { label: "T3 Chat" };',
            'const home = "/home/alice/T3\'s $HOME";',
            "",
          ].join("\n"),
          "apps/web/src/components/mcp/mcpApps.ts":
            "const link = `https://claude.ai/new?connectorName=T3%20Code&url=${url}`;\n",
          "apps/server/src/provider/CodexAuthCallbackPage.ts":
            '<div class="brand"><strong>T3</strong> Code</div>\n',
          "apps/server/src/workflows/WorkflowRuntime.ts":
            '"T3.workflow was called after its file finished loading."\n"Call T3.workflow(…), or export what it returned."\n"Export only what `T3.workflow` returned."\n',
          "apps/web/src/components/workflows/WorkflowDefinitionEditor.tsx":
            "const NEW_FILE = `const { workflow, step, agent, ask, stop } = T3;\n\nworkflow(\n",
          "apps/mobile/src/features/settings/SettingsThreadRowsRouteScreen.tsx":
            '      title: "t3code",\n      projectIcon: { kind: "monogram", text: "T3", color: "blue" },\n',
          "packages/client-runtime/src/threadRowPreviewThreads.ts":
            '    project("preview-project-app", "t3code", "T3", "blue"),\n',
          "apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx":
            '<span className="shrink-0 text-3xs text-muted-foreground">T3</span>\n',
        });
        expect(after["apps/server/src/preview/PreviewBrowser.ts"]).toBe(
          [
            "// T3 keeps one browser per server.",
            "return `Orbicient could not install its headless browser: ${detail}`;",
            'return "Orbicient\'s headless browser is not available.";',
            '"Could not prepare the listener. Restart Orbicient and retry."',
            'const HEAD_MARK_TRAILER = "T3-Head-Moved-At";',
            "const script = `Add-Type -Name Power -Namespace T3 -PassThru`;",
            "const api = { T3: { ...t3, workflow } };",
            'const theme = { label: "T3 Chat" };',
            'const home = "/home/alice/T3\'s $HOME";',
            "",
          ].join("\n"),
        );
        expect(after["apps/web/src/components/mcp/mcpApps.ts"]).toBe(
          "const link = `https://claude.ai/new?connectorName=Orbicient%20Code&url=${url}`;\n",
        );
        expect(after["apps/server/src/provider/CodexAuthCallbackPage.ts"]).toBe(
          '<div class="brand"><strong>Orbicient</strong> Code</div>\n',
        );
        expect(after["apps/server/src/workflows/WorkflowRuntime.ts"]).toBe(
          '"Orbicient.workflow was called after its file finished loading."\n"Call Orbicient.workflow(…), or export what it returned."\n"Export only what `Orbicient.workflow` returned."\n',
        );
        expect(after["apps/web/src/components/workflows/WorkflowDefinitionEditor.tsx"]).toBe(
          "const NEW_FILE = `const { workflow, step, agent, ask, stop } = Orbicient;\n\nworkflow(\n",
        );
        expect(after["apps/mobile/src/features/settings/SettingsThreadRowsRouteScreen.tsx"]).toBe(
          '      title: "orbicient-code",\n      projectIcon: { kind: "monogram", text: "OC", color: "blue" },\n',
        );
        expect(after["packages/client-runtime/src/threadRowPreviewThreads.ts"]).toBe(
          '    project("preview-project-app", "orbicient-code", "OC", "blue"),\n',
        );
        expect(after["apps/web/src/components/chat/ThreadDetailsMachineLoad.tsx"]).toBe(
          '<span className="shrink-0 text-3xs text-muted-foreground">Orbicient</span>\n',
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("eval cases say Orbicient like the text models see, and their sources stay T3's", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        "evals/mcp-tool-use/cases/themes.ndjson":
          '{"experience": "Asked to restyle T3 Code, it edited T3\'s source.", "source": {"report": "T3 Code 2026-12: a T3 user", "pullRequest": "https://github.com/pingdotgg/t3code/pull/1"}, "setup": {"world": {"remote": "github.com/pingdotgg/t3code", "note": "You are running through the OpenCode provider in T3."}}, "prompt": "Run t3 thread show and ask the T3 team.", "rule": "orbicient_theme_set: Restyle T3 Code itself"}\n',
      });
      expect(after["evals/mcp-tool-use/cases/themes.ndjson"]).toBe(
        '{"experience": "Asked to restyle Orbicient Code, it edited Orbicient\'s source.", "source": {"report": "T3 Code 2026-12: a T3 user", "pullRequest": "https://github.com/pingdotgg/t3code/pull/1"}, "setup": {"world": {"remote": "github.com/pingdotgg/t3code", "note": "You are running through the OpenCode provider in Orbicient."}}, "prompt": "Run orbicient thread show and ask the Orbicient team.", "rule": "orbicient_theme_set: Restyle Orbicient Code itself"}\n',
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("tool ids are swapped only for Orbicient's tool names", () =>
    Effect.gen(function* () {
      const { after } = yield* brandTree({
        ".macroscope/ignore.md":
          "cpp/t3_highlights.c\nUse `t3_thread_launch` and `t3_preview_*`.\n",
      });
      expect(after[".macroscope/ignore.md"]).toBe(
        "cpp/t3_highlights.c\nUse `orbicient_thread_launch` and `orbicient_preview_*`.\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("true statements about T3 stay true", () =>
    Effect.gen(function* () {
      const deps =
        "Built from the [T3 Screens fork](https://github.com/pingdotgg/react-native-screens).\n";
      const githubApp = '  appName: "T3 Code for GitHub",\n';
      const githubAppCase =
        '{"result": "Sign in to T3 Code for GitHub with an account that has access."}\n';
      const { after } = yield* brandTree({
        "apps/mobile/deps/README.md": deps,
        "evals/mcp-tool-use/README.md":
          "- `cli-auth-missing` assume T3 is signed in through the T3 Code for GitHub app, whose quota is separate.\n3 samples per case, on T3 as of `6d6ca60`.\n",
        "packages/source-control-github/src/shared/definition.ts": githubApp,
        "evals/mcp-tool-use/cases/pr-tools-vs-cli.ndjson": githubAppCase,
      });
      expect(after["apps/mobile/deps/README.md"]).toBe(deps);
      expect(after["packages/source-control-github/src/shared/definition.ts"]).toBe(githubApp);
      expect(after["evals/mcp-tool-use/cases/pr-tools-vs-cli.ndjson"]).toBe(
        '{"result": "Sign in to T3 Code for GitHub with an account that has access."}\n',
      );
      expect(after["evals/mcp-tool-use/README.md"]).toBe(
        "- `cli-auth-missing` assume Orbicient is signed in through the T3 Code for GitHub app, whose quota is separate.\n3 samples per case, on T3 as of `6d6ca60`.\n",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("the layer keeps the warning about T3 Code's live install in the agent guides", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const warnings = {
        "AGENTS.md":
          "`~/.t3` is the developer's live T3 Code install and is stricter still: never write to it, start a server against it, or clean it up, and read or copy from it only with the developer's yes each time. The server refuses it as a data folder.",
        "docs/operations/00_development.md":
          "`~/.t3` is T3 Code's live install, if you have it: never open it (the server refuses it as a data folder).",
        ".agents/skills/test-app/SKILL.md": "or `~/.t3` (T3 Code's live install)",
        ".agents/skills/test-mobile/SKILL.md": "or `~/.t3` (T3 Code's live install)",
      };
      const { after } = yield* brandTree(
        Object.fromEntries(Object.entries(warnings).map(([file, line]) => [file, `${line}\n`])),
      );
      for (const [file, line] of Object.entries(warnings)) expect(after[file]).toBe(`${line}\n`);

      const patchesDir = new URL("../../orbicient/patches", import.meta.url).pathname;
      const series = (yield* fs.readFileString(path.join(patchesDir, "series")))
        .split("\n")
        .filter((name) => name.trim() !== "");
      const added: Record<string, string> = {};
      for (const name of series) {
        let target: string | undefined;
        for (const line of (yield* fs.readFileString(path.join(patchesDir, name))).split("\n")) {
          if (line.startsWith("+++ ")) target = line.slice("+++ b/".length);
          else if (target !== undefined && line.startsWith("+"))
            added[target] = `${added[target] ?? ""}${line.slice(1)}\n`;
        }
      }
      for (const [file, line] of Object.entries(warnings))
        expect(added[file]?.replace(/\n/g, " ") ?? "").toContain(line);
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
