// @effect-diagnostics nodeBuiltinImport:off - Runs the real check as a child process to prove a git failure is not a pass.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { describe, expect, it } from "vite-plus/test";

import {
  FORBIDDEN_RULES,
  PATH_CATEGORIES,
  PROSE_CATEGORIES,
  REPORT_ONLY_CATEGORIES,
  checkFails,
  findForbiddenHits,
  formatCheckReport,
  isProsePath,
  isScannedPath,
  type ForbiddenHit,
  type ForbiddenRule,
} from "./forbidden-patterns-check.ts";

const claudeFolderRule: ForbiddenRule = {
  category: "other-app-folders",
  pattern: /\.claude\//,
  reason: "Opens Claude's home folder",
};

describe("findForbiddenHits", () => {
  it("reports the category, file and line of each forbidden pattern", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "apps/server/src/telemetry/Example.ts",
          text: 'const fine = 1;\nconst host = "https://ingest.t3.codes";\n',
        },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
    });

    expect(hits.map((hit) => [hit.category, hit.path, hit.line])).toEqual([
      ["telemetry", "apps/server/src/telemetry/Example.ts", 2],
      ["t3-name", "apps/server/src/telemetry/Example.ts", 2],
    ]);
  });

  it("skips a hit allowed for one file, but still reports the same pattern elsewhere", () => {
    const text = 'const transcript = join(home, ".claude/projects");\n';

    const { hits } = findForbiddenHits({
      files: [
        { path: "apps/server/src/allowed.ts", text },
        { path: "apps/server/src/other.ts", text },
      ],
      rules: [claudeFolderRule],
      allowed: [
        {
          path: "apps/server/src/allowed.ts",
          category: "other-app-folders",
          pattern: /\.claude\/projects/,
          reason: "Reads the transcript of a session it launched",
        },
      ],
    });

    expect(hits.map((hit) => hit.path)).toEqual(["apps/server/src/other.ts"]);
  });

  it("lets an allowance excuse only its own category, never other hits on the same line", () => {
    const secretsRule: ForbiddenRule = {
      category: "other-app-secrets",
      pattern: /\.credentials\.json/,
      reason: "Claude Code's saved login",
    };

    const { hits } = findForbiddenHits({
      files: [{ path: "apps/server/src/a.ts", text: 'join(home, ".claude/.credentials.json")' }],
      rules: [claudeFolderRule, secretsRule],
      allowed: [
        {
          path: "apps/server/src/a.ts",
          category: "other-app-folders",
          pattern: /\.claude\//,
          reason: "Only the folder is excused",
        },
      ],
    });

    expect(hits.map((hit) => hit.category)).toEqual(["other-app-secrets"]);
  });

  it("treats an allowance pattern the same on every line, even with the g flag", () => {
    const text = 'join(home, ".claude/x")\njoin(home, ".claude/x")\n';

    const { hits } = findForbiddenHits({
      files: [{ path: "apps/server/src/a.ts", text }],
      rules: [claudeFolderRule],
      allowed: [
        {
          path: "apps/server/src/a.ts",
          category: "other-app-folders",
          pattern: /\.claude\//g,
          reason: "Both lines are excused",
        },
      ],
    });

    expect(hits).toEqual([]);
  });

  it("lets an allowance whose path ends in a slash excuse every file in that folder, and nothing beside it", () => {
    const text = 'join(home, ".claude/x")\n';
    const folder = {
      path: "apps/mobile/modules/native-thing/",
      category: "other-app-folders" as const,
      pattern: /\.claude\//,
      reason: "The whole folder is excused",
    };

    const { hits, unusedAllowances } = findForbiddenHits({
      files: [
        { path: "apps/mobile/modules/native-thing/ios/Module.swift", text },
        { path: "apps/mobile/modules/native-thing/index.ts", text },
        { path: "apps/mobile/modules/native-thing-extra/index.ts", text },
        { path: "apps/mobile/src/native-thing.ts", text },
      ],
      rules: [claudeFolderRule],
      allowed: [folder],
    });

    expect(hits.map((hit) => hit.path)).toEqual([
      "apps/mobile/modules/native-thing-extra/index.ts",
      "apps/mobile/src/native-thing.ts",
    ]);
    expect(unusedAllowances).toEqual([]);
  });

  it("reports an allowance that no longer matches anything, so it cannot hide a comeback", () => {
    const stale = {
      path: "apps/server/src/gone.ts",
      category: "other-app-folders" as const,
      pattern: /\.claude\//,
      reason: "The code it excused was deleted",
    };

    const { unusedAllowances } = findForbiddenHits({
      files: [{ path: "apps/server/src/other.ts", text: "const fine = 1;" }],
      rules: [claudeFolderRule],
      allowed: [stale],
    });

    expect(unusedAllowances).toEqual([stale]);
  });

  it("catches each kind of finding from the investigation", () => {
    const examples = [
      ['readJson(Credentials, path.join(configDir, ".credentials.json"))', "other-app-secrets"],
      ['keychainService: "Chrome Safe Storage",', "other-app-secrets"],
      ['cookieFile: "Cookies.binarycookies",', "other-app-secrets"],
      ['path.join(profile, "cookies.sqlite")', "other-app-secrets"],
      ['"user-agent": `claude-cli/${version} (external, cli)`,', "private-endpoints"],
      ["HttpClientRequest.get(`${API_BASE}/api/oauth/usage`)", "private-endpoints"],
      ['"x-cursor-client-type": "cli",', "private-endpoints"],
      ['"https://raw.githubusercontent.com/pingdotgg/t3code/main/model-manifest.json"', "t3-fetch"],
      ['url: "https://u.expo.dev/d763fcb8-d37c-41ea-a773-b54a0ab4a454",', "t3-fetch"],
      ['curl -fsSL "https://t3.codes/install.sh" | sh', "t3-fetch"],
      // Paths built from a home-folder variable, which the folder-name rule cannot see.
      ['.readFileString(path.join(codexHome, "models_cache.json"))', "other-app-folders"],
      ['readBypassSettings(path.join(homePath, "remote-settings.json"))', "other-app-folders"],
      [
        'const profile = fxHome ? fxHome : home ? path.join(home, ".fx") : undefined;',
        "other-app-folders",
      ],
    ] as const;

    for (const [line, category] of examples) {
      const { hits } = findForbiddenHits({
        files: [{ path: "apps/server/src/example.ts", text: line }],
        rules: FORBIDDEN_RULES,
        allowed: [],
      });
      expect(hits.map((hit) => hit.category)).toContain(category);
    }
  });
});

describe("the T3 Connect category", () => {
  const hitIn = (category: ForbiddenHit["category"]): ForbiddenHit => ({
    category,
    path: "apps/server/src/example.ts",
    line: 1,
    text: "",
    reason: "",
  });

  it("fails on a Connect hit", () => {
    expect(REPORT_ONLY_CATEGORIES.has("connect")).toBe(false);
    expect(
      checkFails({
        hits: [hitIn("connect")],
        unusedAllowances: [],
        reportOnly: REPORT_ONLY_CATEGORIES,
      }),
    ).toBe(true);
  });

  it("still fails on another category's hit or an unused allowance", () => {
    const reportOnly = REPORT_ONLY_CATEGORIES;

    expect(
      checkFails({
        hits: [hitIn("connect"), hitIn("telemetry")],
        unusedAllowances: [],
        reportOnly,
      }),
    ).toBe(true);
    expect(
      checkFails({
        hits: [],
        unusedAllowances: [
          {
            path: "apps/server/src/gone.ts",
            category: "connect",
            pattern: /clerk/,
            reason: "The code it excused was deleted",
          },
        ],
        reportOnly,
      }),
    ).toBe(true);
    expect(checkFails({ hits: [], unusedAllowances: [], reportOnly })).toBe(false);
  });

  it("catches each piece of T3 Connect, and none of its look-alikes", () => {
    const connectCategories = (line: string) =>
      findForbiddenHits({
        files: [{ path: "apps/server/src/example.ts", text: line }],
        rules: FORBIDDEN_RULES,
        allowed: [],
      }).hits.map((hit) => hit.category);

    const connect = [
      'import { ClerkProvider } from "@clerk/react";',
      'const appUrl = "https://app.t3.codes";',
      "relayUrl: process.env.T3CODE_RELAY_URL,",
      'headers["x-t3-relay-delivery-id"] = id;',
      'const binary = path.join(toolsDir, "cloudflared");',
      'HttpApiGroup.make("connect").prefix("/api/connect")',
      'import * as Notifications from "expo-notifications";',
      "await Notifications.getDevicePushTokenAsync();",
      'label: "Turn on T3 Connect",',
      'const frontendApi = "clerk.t3.codes";',
      'const relay = "https://relay.t3.codes/v1";',
      'const preview = "https://preview.t3.codes";',
      'const nightly = "https://nightly.app.t3.codes";',
      'const RELAY_URL_SECRET = "cloud-relay-url";',
      "const logPrefix = `t3-relay-client-log-${pid}`;",
      'const mint = "/api/t3-connect/mint-credential";',
      'const guestRoute = "/api/guest";',
      'implementation("com.google.firebase:firebase-messaging:24.1.0")',
      "import com.google.firebase.messaging.RemoteMessage",
      "class AgentNotifications : ExpoFirebaseMessagingService() {",
      "googleServicesFile: process.env.T3CODE_ANDROID_GOOGLE_SERVICES_FILE,",
      "await Notifications.getExpoPushTokenAsync();",
      "readonly pushToStartToken?: string;",
      'import * as ManagedRelay from "@t3tools/client-runtime/relay";',
      'import { RelayWebClientId } from "@t3tools/contracts/relay";',
      "const api = yield* HttpApiClient.make(RelayApi);",
      'providerKind: "cloudflare_tunnel",',
      '"frame-src https://challenges.cloudflare.com",',
      "export function GuestPage() {",
      "readonly guestShare: ThreadGuestShare | null;",
      'import { reduceGuestStream } from "./guestStream.logic";',
    ];
    for (const line of connect) {
      expect(connectCategories(line), line).toContain("connect");
    }

    const lookAlikes = [
      "yield* PeerThreadRelay.stream(threadId);",
      "const tunnel = yield* previewTunnel.open(port);",
      'const scopes = ["relay:read"];',
      'const DATABASE = "t3code:cloud-auth";',
      'const KEY = "relay-dpop-proof-key";',
      'if (pathname === "/connect-agent") return;',
      'case "thread.guest-share-updated":',
      "const connect = issueTrackersConnect(tracker);",
      'iceTransportPolicy: "relay",',
      "// T3 connection grace keeps a backgrounded socket alive for a moment.",
      "const pushToken = () => {",
    ];
    for (const line of lookAlikes) {
      expect(connectCategories(line), line).not.toContain("connect");
    }
  });
});

describe("the T3-name category", () => {
  const t3NameHits = (line: string) =>
    findForbiddenHits({
      files: [{ path: "apps/server/src/example.ts", text: line }],
      rules: FORBIDDEN_RULES,
      allowed: [],
    }).hits.filter((hit) => hit.category === "t3-name");

  it("counts T3 names without failing while the category is report only", () => {
    expect(REPORT_ONLY_CATEGORIES.has("t3-name")).toBe(true);
    expect(
      checkFails({
        hits: [{ category: "t3-name", path: "apps/web/src/a.ts", line: 1, text: "", reason: "" }],
        unusedAllowances: [],
        reportOnly: REPORT_ONLY_CATEGORIES,
      }),
    ).toBe(false);
  });

  it("catches each kind of T3 name", () => {
    const positives = [
      'title: "T3 Code",',
      'const KEY = "t3code:theme";',
      'scheme: "t3code",',
      "readonly t3codeCommitHash: string;",
      "// oxlint-disable-next-line orbicient/no-low-value-comments -- reason",
      "process.env.T3CODE_HOME",
      'CUSTOM="first\\nT3CODE_LAN=example"',
      'import * as Git from "@t3tools/shared/git";',
      'appId: "com.t3tools.t3code",',
      'CLAUDE_CODE_ENTRYPOINT: "t3-code",',
      '"mcp__t3-code__t3_thread_read"',
      '"completed": "Created T3 threads",',
      "// T3 patch: a top inset shrinks the room",
      "Copyright (c) 2026 T3 Tools Inc.",
      "Allow T3 Connect (no effect)",
      'name: "t3_thread_launch",',
      'const SESSION_COOKIE = "t3_session";',
      "Run `t3 serve` first.",
      'Command.make("t3", flags)',
      'path.join(directory, windows ? "t3.cmd" : "t3")',
      "return `t3@${channel}`;",
      '"--filter=t3",',
      "vp run --filter t3 start",
      "websocket layer (`t3`)",
      'export const T3_PROJECT_FILE_NAME = "t3.json";',
      "const summary = summarizeT3ToolCalls(calls);",
      "const home = t3Home;",
      'const link = "t3-thread://v2/env/thread";',
      'const marker = ".t3";',
      'const host = "suspense-vps.hel1.t3.sh";',
      'const tag = "t3/auth/EnvironmentAuth";',
      'const prefix = "refs/t3/checkpoints/";',
      "Run `t3 --help` to see every command.",
      '"5a1": ["The t3@", ["version"], " update failed."],',
      'const KEY = "t3:paste-as-text";',
      'const grant = "urn:t3:params:oauth:grant-type:device";',
      'const method = "$t3:jsonrpc:cancel";',
      'dependsOn: ["t3#build"],',
      'message: "Install the t3 command first.",',
      'title: "Remove t3 from this machine?",',
      "yield* logInfo(`Installed t3 ${version}`);",
      "package com.t3tools.t3highlights",
      'const NO_PROVIDER = "t3code_no_provider";',
      'import { run } from "./t3.ts";',
    ];
    for (const line of positives) {
      expect(t3NameHits(line), line).not.toEqual([]);
    }
  });

  it("ignores the look-alikes", () => {
    const lookAlikes = [
      "const view = new Uint32Array(buffer);",
      "uint32_t value = INT32_MAX;",
      "const samples = new Float32Array(size);",
      "const word = view.getUint32(0);",
      "HEDLEY_CONCAT3(a, b, c)",
      "const scene = React3;",
      "case XF86MacroPreset3:",
      "simde_float32 lane;",
      "i32_load8_u_default32(&instance->w2c_memory, 0)",
      "static inline t3 name##_unchecked(",
      "return (t3)(t2)result;",
      '"react-native-screens": "file:./deps/react-native-screens-5.0.0-t3.63.tgz",',
      'const id = "msg_0eb809c070018it3RDEnTWfluL";',
      'const slug = "bt3kw2qpn";',
    ];
    for (const line of lookAlikes) {
      expect(t3NameHits(line), line).toEqual([]);
    }
  });

  it("reads prose for the T3-name category only", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "docs/user/guide.md",
          text: "Open T3 Code, then read ~/.claude/settings.json",
          prose: true,
        },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
      proseCategories: PROSE_CATEGORIES,
    });

    expect(new Set(hits.map((hit) => hit.category))).toEqual(new Set(["t3-name"]));
    expect(isProsePath("docs/user/guide.md")).toBe(true);
    expect(isProsePath("README.md")).toBe(true);
    expect(isProsePath(".agents/skills/test-app/SKILL.md")).toBe(true);
    expect(isProsePath("apps/web/src/App.tsx")).toBe(false);
    expect(isProsePath(".repos/effect/README.md")).toBe(false);
    expect(isProsePath("apps/web/src/__fixtures__/notes.md")).toBe(false);
    expect(isScannedPath("docs/user/guide.md")).toBe(false);
  });

  it("flags a T3 name in the path of a file it does not read", () => {
    const { hits } = findForbiddenHits({
      files: [
        { path: "assets/prod/t3-black-windows.ico", text: "", pathOnly: true },
        { path: "packages/shared/src/t3ProjectFile.test.ts", text: "T3 Code", pathOnly: true },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    });

    expect(hits.map((hit) => [hit.path, hit.line])).toEqual([
      ["assets/prod/t3-black-windows.ico", 0],
      ["packages/shared/src/t3ProjectFile.test.ts", 0],
    ]);
  });

  it("flags a T3 name in a file path", () => {
    const { hits } = findForbiddenHits({
      files: [{ path: "apps/web/src/components/T3Wordmark.tsx", text: "export const x = 1;" }],
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    });

    expect(hits.map((hit) => [hit.category, hit.line, hit.text])).toEqual([
      ["t3-name", 0, "apps/web/src/components/T3Wordmark.tsx"],
    ]);
  });
});

describe("formatCheckReport", () => {
  const hit = (category: ForbiddenHit["category"], path: string, line: number): ForbiddenHit => ({
    category,
    path,
    line,
    text: `text on line ${line}`,
    reason: "a reason",
  });

  it("sums report-only hits per folder, and lists only failing hits line by line, last", () => {
    const report = formatCheckReport({
      hits: [
        hit("connect", "apps/web/b.ts", 1),
        hit("connect", "apps/web/a.ts", 4),
        hit("connect", "apps/web/b.ts", 9),
        hit("connect", "scripts/c.ts", 2),
        hit("connect", "README.md", 3),
        hit("telemetry", "apps/server/c.ts", 7),
      ],
      unusedAllowances: [],
      reportOnly: new Set(["connect"]),
      filesScanned: 50,
    });

    const text = report.lines.join("\n");
    expect(text).toContain(
      "  (root)  1 hits — README.md 1\n  apps/web  3 hits — apps/web/b.ts 2, apps/web/a.ts 1\n  scripts  1 hits — scripts/c.ts 1",
    );
    expect(text).not.toContain("text on line 9");
    expect(text).toContain("  apps/server/c.ts:7  [a reason]  text on line 7");
    expect(text.indexOf("apps/web/a.ts")).toBeLessThan(text.indexOf("apps/server/c.ts:7"));
    expect(report.lines.at(-2)).toBe("\n1 forbidden hits in 1 files (50 files scanned).");
    expect(report.lines.at(-1)).toBe("5 report-only hits in 4 files (connect), not failing yet.");
    expect(report.fails).toBe(true);
  });

  it("names only the three largest files of a folder", () => {
    const report = formatCheckReport({
      hits: [
        hit("connect", "apps/web/a.ts", 1),
        hit("connect", "apps/web/b.ts", 1),
        hit("connect", "apps/web/b.ts", 2),
        hit("connect", "apps/web/c.ts", 1),
        hit("connect", "apps/web/c.ts", 2),
        hit("connect", "apps/web/c.ts", 3),
        hit("connect", "apps/web/d.ts", 1),
        hit("connect", "apps/web/d.ts", 2),
        hit("connect", "apps/web/d.ts", 3),
        hit("connect", "apps/web/d.ts", 4),
      ],
      unusedAllowances: [],
      reportOnly: new Set(["connect"]),
      filesScanned: 4,
    });

    expect(report.lines).toContain(
      "  apps/web  10 hits — apps/web/d.ts 4, apps/web/c.ts 3, apps/web/b.ts 2",
    );
  });

  it("passes with only report-only hits, and fails on an unused allowance", () => {
    const allowance = {
      path: "apps/server/src/gone.ts",
      category: "telemetry" as const,
      pattern: /posthog/,
      reason: "The code it excused was deleted",
    };

    const reportOnlyOnly = formatCheckReport({
      hits: [hit("connect", "apps/web/a.ts", 1)],
      unusedAllowances: [],
      reportOnly: new Set(["connect"]),
      filesScanned: 5,
    });
    const stale = formatCheckReport({
      hits: [],
      unusedAllowances: [allowance],
      reportOnly: new Set(["connect"]),
      filesScanned: 5,
    });

    expect(reportOnlyOnly.fails).toBe(false);
    expect(stale.fails).toBe(true);
    expect(stale.lines.join("\n")).toContain(
      "Unused allowance (delete it): apps/server/src/gone.ts telemetry /posthog/",
    );
  });
});

describe("T3 Code's home folder", () => {
  it("flags a ~/.t3 path in shipped text", () => {
    const path = "skills/orbicient-workflows/SKILL.md";
    const { hits } = findForbiddenHits({
      files: [{ path, text: "Put a `.ts` file in `~/.t3/workflows/`.", prose: isProsePath(path) }],
      rules: FORBIDDEN_RULES,
      allowed: [],
      proseCategories: PROSE_CATEGORIES,
    });

    expect(isScannedPath(path)).toBe(true);
    expect(hits.map((hit) => hit.category)).toContain("other-app-folders");
  });

  it("leaves Orbicient's own folder and look-alike names alone", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "apps/server/src/example.ts",
          text: 'const a = "~/.orbicient/workflows";\nconst b = "~/.t3code-cache";',
        },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
    });

    expect(hits.filter((hit) => hit.category === "other-app-folders")).toEqual([]);
  });
});

describe("isScannedPath", () => {
  it("scans code and config, and skips tests, fixtures, prose and vendored code", () => {
    expect(isScannedPath("apps/server/src/telemetry/AnalyticsService.ts")).toBe(true);
    expect(isScannedPath(".github/workflows/release.yml")).toBe(true);
    expect(isScannedPath("apps/mobile/app.config.ts")).toBe(true);

    expect(isScannedPath("apps/server/src/telemetry/AnalyticsService.test.ts")).toBe(false);
    expect(isScannedPath("scripts/scenarios/home-path-tool-rows-show-as-written.e2e.ts")).toBe(
      false,
    );
    expect(isScannedPath("apps/web/src/components/Thing.spec.ts")).toBe(false);
    expect(isScannedPath("apps/server/src/orchestration-v2/testkit/ProviderReplayHarness.ts")).toBe(
      false,
    );
    expect(isScannedPath("packages/shared/src/testing/providerEnv.ts")).toBe(false);
    expect(isScannedPath("apps/web/src/__fixtures__/thread.json")).toBe(false);
    expect(isScannedPath("docs/user/telemetry.md")).toBe(false);
    expect(isScannedPath(".repos/effect/packages/effect/src/index.ts")).toBe(false);
    expect(isScannedPath("scripts/forbidden-patterns-check.ts")).toBe(false);
  });
});

it("fails instead of passing when git cannot list the files", () => {
  const result = NodeChildProcess.spawnSync(
    NodeProcess.execPath,
    [NodePath.join(import.meta.dirname, "forbidden-patterns-check.ts")],
    { encoding: "utf8", env: { ...NodeProcess.env, GIT_DIR: "/nonexistent-git-dir" } },
  );

  expect(result.status).not.toBe(0);
});
