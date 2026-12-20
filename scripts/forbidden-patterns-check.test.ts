// oxlint-disable effecttsgo/node-builtin-import -- Runs the real check as a child process to prove a git failure is not a pass.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { describe, expect, it } from "vite-plus/test";

import {
  ALLOWED_HITS,
  FORBIDDEN_RULES,
  PATH_CATEGORIES,
  checkFails,
  findAddressHits,
  findDependencyHits,
  findForbiddenHits,
  formatCheckReport,
  isScannedPath,
  type AllowedAddresses,
  type AllowedHit,
  type DependencyPolicy,
  type ForbiddenHit,
  type ForbiddenRule,
} from "./forbidden-patterns-check.ts";

const readRepoJson = (path: string): unknown =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "..", path), "utf8"));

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
    expect(checkFails({ hits: [hitIn("connect")], unusedAllowances: [] })).toBe(true);
  });

  it("still fails on another category's hit or an unused allowance", () => {
    expect(checkFails({ hits: [hitIn("connect"), hitIn("telemetry")], unusedAllowances: [] })).toBe(
      true,
    );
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
      }),
    ).toBe(true);
    expect(checkFails({ hits: [], unusedAllowances: [] })).toBe(false);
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
      files: [{ path: "docs/user/example.md", text: line }],
      rules: FORBIDDEN_RULES,
      allowed: [],
    }).hits.filter((hit) => hit.category === "t3-name");

  it("fails on a T3 name", () => {
    expect(
      checkFails({
        hits: [{ category: "t3-name", path: "apps/web/src/a.ts", line: 1, text: "", reason: "" }],
        unusedAllowances: [],
      }),
    ).toBe(true);
  });

  it("catches each kind of T3 name", () => {
    const positives = [
      'title: "T3 Code",',
      'const KEY = "t3code:theme";',
      'scheme: "t3code",',
      "readonly t3codeCommitHash: string;",
      "// oxlint-disable-next-line t3code/no-low-value-comments -- reason",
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

  it("every category reads prose", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "docs/user/guide.md",
          text: "Open T3 Code, then read ~/.claude/settings.json",
        },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
    });

    expect(new Set(hits.map((hit) => hit.category))).toEqual(
      new Set(["t3-name", "other-app-folders"]),
    );
    expect(isScannedPath("docs/user/guide.md")).toBe(true);
    expect(isScannedPath("README.md")).toBe(true);
    expect(isScannedPath(".repos/effect/README.md")).toBe(false);
    expect(isScannedPath("apps/web/src/__fixtures__/notes.md")).toBe(false);
  });

  it("flags a T3 name in the path of an icon, but not of an internal file", () => {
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
    ]);
  });

  it("flags a T3 name in the path of a doc", () => {
    const { hits } = findForbiddenHits({
      files: [{ path: "docs/user/T3Guide.md", text: "Orbicient Code" }],
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    });

    expect(hits.map((hit) => [hit.category, hit.line, hit.text])).toEqual([
      ["t3-name", 0, "docs/user/T3Guide.md"],
    ]);
  });

  it("an internal T3 identifier no longer fails", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "apps/server/src/example.ts",
          text: [
            'import * as Git from "@t3tools/shared/git";',
            "const level = process.env.T3CODE_LOG_LEVEL;",
            'const KEY = "t3code:theme";',
            'name: "t3_thread_launch",',
            "export const T3_PROJECT_FILE_NAME = projectFile;",
          ].join("\n"),
        },
        { path: "packages/shared/src/t3ProjectFile.ts", text: "export const x = 1;" },
        { path: "apps/web/src/components/T3Wordmark.tsx", text: "export const x = 1;" },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    });

    expect(hits).toEqual([]);
  });

  it("reading T3 Code's machine identity fails in shipped code", () => {
    const lines = [
      "const home = process.env.T3CODE_HOME;",
      'const port = Config.Port("T3CODE_PORT");',
      'const host = env["T3CODE_HOST"];',
      'export const SERVICE_LAUNCHER_CONTEXT_ENV = "T3_SERVICE_LAUNCHER_CONTEXT";',
      'export const SERVICE_UNIT_ENV = "T3_BOOT_SERVICE_UNIT";',
      'bin_dir="${T3CODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"',
      'return join(yield* HostProcess.HomeDirectory, ".t3");',
      'STATE_DIR="$HOME/.t3/ssh-launch/$STATE_KEY"',
      'const APP_BUNDLE_ID = "com.t3tools.t3code";',
      'const DESKTOP_PRODUCTION_SCHEME = "t3code";',
      'export const ORIGINS = ["t3code://app", "t3code-dev://app"] as const;',
      'const names = { current: "t3code-v2", legacy: "T3 Code (Alpha)" };',
    ];
    const { hits } = findForbiddenHits({
      files: [{ path: "apps/server/src/identity.ts", text: lines.join("\n") }],
      rules: FORBIDDEN_RULES.filter((rule) => rule.category === "t3-identity"),
      allowed: [],
    });

    expect(hits.map((hit) => hit.line)).toEqual(lines.map((_, index) => index + 1));
  });

  it("Orbicient's own identity and T3 Code's other names pass the identity check", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "apps/server/src/identity.ts",
          text: [
            "const home = process.env.ORBICIENT_HOME;",
            'const offset = Config.Int("T3CODE_PORT_OFFSET");',
            'return join(yield* HostProcess.HomeDirectory, ".orbicient");',
            "const temporary = `${target}.t3-${randomUUID()}`;",
            "const key = `branch.${branch}.t3-merge-base`;",
            'readonly attribution: "automation" | "agent" | "t3code" | null;',
            " * Markdown reads `C:\\work\\.t3` as `C:\\work.t3`.",
            "const link = /^https:\\/\\/app\\.t3\\.codes/;",
          ].join("\n"),
        },
        { path: "apps/server/src/identity.test.ts", text: "process.env.T3CODE_HOME;" },
      ],
      rules: FORBIDDEN_RULES.filter((rule) => rule.category === "t3-identity"),
      allowed: [],
    });

    expect(hits).toEqual([]);
  });

  it("an email address on a T3 domain fails in shipped code", () => {
    const lines = [
      '    GIT_CONFIG_VALUE_2: "noreply@t3.codes",',
      "  s.author = { 'T3 Tools' => 'hello@t3tools.com' }",
      'const support = "help@mail.t3.gg";',
      'const chat = "team@t3.chat";',
    ];
    const { hits } = findForbiddenHits({
      files: [
        { path: "packages/source-control-github/src/server/rebase.ts", text: lines.join("\n") },
      ],
      rules: FORBIDDEN_RULES.filter((rule) => rule.category === "t3-identity"),
      allowed: [],
    });

    expect(hits.map((hit) => hit.line)).toEqual(lines.map((_, index) => index + 1));
  });

  it("Orbicient's own address and T3 links without an address pass the email check", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "packages/source-control-github/src/server/rebase.ts",
          text: [
            '    GIT_CONFIG_VALUE_2: "noreply@orbicient.invalid",',
            'const docs = "https://t3.codes/docs";',
            'const scoped = "@t3tools/contracts";',
          ].join("\n"),
        },
        { path: "scripts/metrics/core/forge.ts", text: '"user.email=bench@t3.codes",' },
      ],
      rules: FORBIDDEN_RULES.filter((rule) => rule.category === "t3-identity"),
      allowed: [],
    });

    expect(hits).toEqual([]);
  });

  it("visible T3 copy still fails", () => {
    const { hits } = findForbiddenHits({
      files: [
        { path: "apps/web/src/i18n/translations/en.json", text: '  "a1": "Created T3 threads",' },
        { path: "apps/mobile/src/i18n/translations/de.json", text: '  "b2": "T3 Code öffnen",' },
        { path: "docs/user/install.md", text: "Run `t3 serve` first." },
        { path: "apps/desktop/src/window/DesktopWindow.ts", text: 'title: "T3 Code (Nightly)",' },
        { path: "apps/web/src/components/Header.tsx", text: "<span>T3 Code</span>" },
        { path: "apps/desktop/resources/t3-icon.png", text: "", pathOnly: true },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    });

    const named = hits.filter((hit) => hit.category === "t3-name");
    expect(new Set(named.map((hit) => hit.path))).toEqual(
      new Set([
        "apps/web/src/i18n/translations/en.json",
        "apps/mobile/src/i18n/translations/de.json",
        "docs/user/install.md",
        "apps/desktop/src/window/DesktopWindow.ts",
        "apps/web/src/components/Header.tsx",
        "apps/desktop/resources/t3-icon.png",
      ]),
    );
  });

  it("bare T3 in a string or interface text fails in code, and T3's internal names pass", () => {
    const named = [
      '      "T3 could not confirm whether conversation history reached the provider.",',
      "    return `T3's headless browser is not available on ${platform}.`;",
      '                  <span className="shrink-0 text-3xs text-muted-foreground">T3</span>',
      "      link: (url) => `https://claude.ai/new?connectorName=T3%20Code&url=${url}`,",
      "  }, never settings.json, and T3's source only when asked to edit it.",
      '        "T3.workflow was called after its file finished loading.",',
      '      projectIcon: { kind: "monogram", text: "T3", color: "blue" },',
      '  label: "T3 Chat",',
    ];
    const internal = [
      "    T3: { ...t3, workflow },",
      'const HEAD_MARK_TRAILER = "T3-Head-Moved-At";',
      '    message: "T3-Mode-Limit must be <runtimeMode>/<interactionMode>.",',
      "  [void][T3.Env]::SendMessageTimeout([System.IntPtr]0xffff, 'Environment')",
      "// T3 keeps this in sync with the server.",
      " * T3 reads the file before the server starts.",
      'const file = T3ProjectFile.load("a");',
      "export interface T3 extends T3State {",
      '  owner: "T3 Tools",',
    ];
    const { hits } = findForbiddenHits({
      files: [{ path: "apps/server/src/example.ts", text: [...named, ...internal].join("\n") }],
      rules: FORBIDDEN_RULES,
      allowed: [],
    });

    expect(hits.filter((hit) => hit.category === "t3-name").map((hit) => hit.line)).toEqual(
      named.map((_, index) => index + 1),
    );
  });
});

describe("a T3 Connect file moved to a new folder", () => {
  it("still fails, because Connect is found by what a file holds, not where it lives", () => {
    const text = [
      'import * as ManagedRelay from "@t3tools/client-runtime/relay";',
      'import { ClerkProvider } from "@clerk/react";',
      'const relay = "https://relay.t3.codes/v1";',
    ].join("\n");
    const movedTo = "packages/brand-new-place/src/remote/Link.ts";

    const { hits } = findForbiddenHits({
      files: [{ path: movedTo, text }],
      rules: FORBIDDEN_RULES,
      allowed: [
        ...ALLOWED_HITS,
        {
          path: "apps/server/src/relay/ManagedRelay.ts",
          category: "connect",
          pattern: /ManagedRelay|clerk|relay\.t3\.codes/i,
          reason: "an allowance at the file's old path",
        },
      ],
      pathCategories: PATH_CATEGORIES,
    });

    const connectLines = hits.filter((hit) => hit.category === "connect").map((hit) => hit.line);
    expect(new Set(connectLines)).toEqual(new Set([1, 2, 3]));
    expect(checkFails({ hits, unusedAllowances: [] })).toBe(true);
  });
});

describe("the Orbicient layer's own data", () => {
  const patchPath = "orbicient/patches/0001-remove-connect.patch";
  const patch = (target: string, body: ReadonlyArray<string>) =>
    [
      `diff --git a/${target} b/${target}`,
      `--- a/${target}`,
      `+++ b/${target}`,
      "@@ -1,3 +1,3 @@",
      ...body,
    ].join("\n");
  const scan = (files: ReadonlyArray<{ path: string; text: string }>) =>
    findForbiddenHits({
      files,
      rules: FORBIDDEN_RULES,
      allowed: [],
      pathCategories: PATH_CATEGORIES,
    }).hits;

  it("a Connect line added by a layer patch fails", () => {
    const text = patch("apps/web/src/remote/Link.ts", [
      " const keep = 1;",
      '-import { ClerkProvider } from "@clerk/react";',
      '+import * as ManagedRelay from "@t3tools/client-runtime/relay";',
      " const end = 2;",
    ]);

    expect(
      scan([{ path: patchPath, text }]).map((hit) => [hit.category, hit.path, hit.line]),
    ).toEqual([["connect", patchPath, 7]]);

    const address = '+const sink = "https://collector.new-vendor.com";';
    const allowed: AllowedAddresses = {
      note: "test list",
      providerSources: { purpose: "none", hosts: [] },
      groups: [],
    };
    const shippedPatch = patch("apps/server/src/sink.ts", [address]);
    const toolingPatch = patch("scripts/sink.ts", [address]);
    expect(
      findAddressHits({ files: [{ path: patchPath, text: shippedPatch }], allowed }).hits.map(
        (hit) => [hit.path, hit.line],
      ),
    ).toEqual([[patchPath, 5]]);
    expect(
      findAddressHits({ files: [{ path: patchPath, text: toolingPatch }], allowed }).hits,
    ).toEqual([]);
  });

  it("a Connect line removed by a layer patch passes", () => {
    const text = patch("apps/web/src/remote/Link.ts", [
      " const keep = 1;",
      '-import { ClerkProvider } from "@clerk/react";',
      '-import * as ManagedRelay from "@t3tools/client-runtime/relay";',
      '-const relay = "https://relay.t3.codes/v1";',
      " const end = 2;",
    ]);

    expect(scan([{ path: patchPath, text }])).toEqual([]);
  });

  it("a layer patch's lines in a test file are skipped, as the test file itself is", () => {
    const text = patch("apps/desktop/src/app/DesktopUserData.test.ts", [
      '+it.effect.each(["T3 Code (Alpha)"])("never reads %s", () => Effect.void);',
    ]);

    expect(scan([{ path: patchPath, text }])).toEqual([]);
  });

  it("an own file under orbicient/files is checked as shipped code", () => {
    const ownPath = "orbicient/files/apps/server/src/Own.ts";
    const text =
      'const sink = "https://collector.new-vendor.com";\nprocess.dlopen(module, binaryPath);';
    const allowed: AllowedAddresses = {
      note: "test list",
      providerSources: { purpose: "none", hosts: [] },
      groups: [],
    };

    expect(
      findAddressHits({ files: [{ path: ownPath, text }], allowed }).hits.map((hit) => [
        hit.path,
        hit.line,
      ]),
    ).toEqual([[ownPath, 1]]);
    expect(
      scan([{ path: ownPath, text }]).map((hit) => [hit.category, hit.path, hit.line]),
    ).toEqual([["native-loader", ownPath, 2]]);

    const { hits, unusedAllowances } = findForbiddenHits({
      files: [{ path: ownPath, text }],
      rules: FORBIDDEN_RULES,
      allowed: [
        {
          path: "apps/server/src/Own.ts",
          category: "native-loader",
          pattern: /process\.dlopen/,
          reason: "an allowance at the path the file ships to",
        },
      ],
    });
    expect(hits).toEqual([]);
    expect(unusedAllowances).toEqual([]);
  });

  it("brand.json is not scanned", () => {
    expect(isScannedPath("orbicient/brand.json")).toBe(false);
    expect(isScannedPath("orbicient/layer.json")).toBe(false);
    expect(isScannedPath("orbicient/patches/series")).toBe(true);
  });

  it("the layer's copy of the check is not scanned, as the check itself is not", () => {
    expect(isScannedPath("orbicient/files/scripts/forbidden-patterns-check.ts")).toBe(false);
  });
});

describe("the native-loader category", () => {
  it("a native loader is flagged", () => {
    const loaders = [
      'import koffi from "koffi";',
      "const lib = koffi.load(libraryPath);",
      'const ffi = require("ffi-napi");',
      "process.dlopen(module, binaryPath);",
      'const handle = dlopen("libfoo.dylib", RTLD_NOW);',
      'System.loadLibrary("speech")',
      'const native = require("./build/Release/addon.node");',
      'import { dlopen } from "bun:ffi";',
    ];
    for (const line of loaders) {
      const { hits } = findForbiddenHits({
        files: [{ path: "apps/server/src/example.ts", text: line }],
        rules: FORBIDDEN_RULES,
        allowed: [],
      });
      expect(
        hits.map((hit) => hit.category),
        line,
      ).toContain("native-loader");
    }
  });

  it("ignores names that only look like a loader", () => {
    const { hits } = findForbiddenHits({
      files: [
        {
          path: "apps/server/src/example.ts",
          text: 'const coffee = "koffing";\nconst node = tree.node("a");\nloadLibraryState();',
        },
      ],
      rules: FORBIDDEN_RULES,
      allowed: [],
    });
    expect(hits.filter((hit) => hit.category === "native-loader")).toEqual([]);
  });
});

describe("the new-address category", () => {
  const allowed: AllowedAddresses = {
    note: "test list",
    providerSources: {
      purpose: "each provider's own official download source",
      hosts: ["downloads.claude.ai", "releases.openai.com"],
    },
    groups: [{ purpose: "source control", hosts: ["github.com", "*.githubusercontent.com"] }],
  };
  const addressHits = (path: string, text: string) =>
    findAddressHits({ files: [{ path, text }], allowed }).hits;

  it("a new address in shipped code fails", () => {
    const hits = addressHits(
      "apps/server/src/example.ts",
      'const fine = "https://github.com/owner/repo";\nawait fetch("https://collector.new-vendor.com/v1/events");\nconst host = "api.other-vendor.io";',
    );

    expect(hits.map((hit) => [hit.category, hit.path, hit.line])).toEqual([
      ["new-address", "apps/server/src/example.ts", 2],
      ["new-address", "apps/server/src/example.ts", 3],
    ]);
    expect(hits[0]?.reason).toContain("collector.new-vendor.com");
    expect(hits[1]?.reason).toContain("api.other-vendor.io");
    expect(checkFails({ hits, unusedAllowances: [] })).toBe(true);
  });

  it("an allowed provider download source passes", () => {
    expect(
      addressHits(
        "apps/server/src/provider/Drivers/ClaudeMaintenance.ts",
        'const NATIVE_RELEASES = "https://downloads.claude.ai/claude-code-releases";\nconst CHANNEL = "https://releases.openai.com/codex/channels/latest";',
      ),
    ).toEqual([]);
    const real = readRepoJson("orbicient/allowed-addresses.json") as AllowedAddresses;
    expect(real.providerSources.hosts).toContain("downloads.claude.ai");
  });

  it("allows a listed wildcard's subdomains, local and reserved names, and reads only shipped code", () => {
    const text = [
      'const media = "https://objects.githubusercontent.com/a";',
      'const local = "http://localhost:3000";',
      'const loop = "http://127.0.0.1:8080";',
      'const sample = "https://api.example.com";',
      'const fake = "https://fixture.invalid";',
      'const own = "https://orbicient-page.localhost";',
      "const built = `https://${host}/path`;",
      'const appId = "com.orbicient.code.dev";',
    ].join("\n");
    expect(addressHits("packages/shared/src/example.ts", text)).toEqual([]);

    const unlisted = 'fetch("https://collector.new-vendor.com")';
    expect(addressHits("scripts/release.ts", unlisted)).toEqual([]);
    expect(addressHits("docs/user/guide.md", unlisted)).toEqual([]);
    expect(addressHits("apps/server/scripts/fetch-schema.ts", unlisted)).toEqual([]);
    expect(addressHits("apps/web/src/i18n/translations/en.json", unlisted)).not.toEqual([]);
  });

  it("a host in a constant ending in .dev fails", () => {
    const hits = addressHits(
      "apps/server/src/example.ts",
      [
        'const HOST = "ingest.vendor.dev";',
        'const BADGES = ["preview.vendor.app/"];',
        'const endpoint = "collector.vendor.cloud:443";',
      ].join("\n"),
    );

    expect(hits.map((hit) => [hit.line, hit.reason.split(" ")[0]])).toEqual([
      [1, "ingest.vendor.dev"],
      [2, "preview.vendor.app"],
      [3, "collector.vendor.cloud"],
    ]);
  });

  it("a host ending in .sh fails", () => {
    const hits = addressHits(
      "packages/shared/src/example.ts",
      'const T3_DOMAIN = "t3.sh";\nconst installer = "t3.sh/install";',
    );

    expect(hits.map((hit) => [hit.line, hit.reason.split(" ")[0]])).toEqual([
      [1, "t3.sh"],
      [2, "t3.sh"],
    ]);
  });

  it("a name never fetched passes with a written allowance; an allowance nothing uses is reported", () => {
    const path = "apps/server/src/mcp/Example.ts";
    const text = [
      "// Spec: https://spec.vendor.io/transports",
      'await fetch("https://spec.vendor.io/v1");',
    ].join("\n");
    const comment: AllowedHit = {
      path,
      category: "new-address",
      pattern: /^\s*\/\/ Spec: https:\/\/spec\.vendor\.io\//,
      reason: "a spec link in a comment, never fetched",
    };
    const stale: AllowedHit = {
      path: "apps/server/src/gone.ts",
      category: "new-address",
      pattern: /gone\.vendor\.io/,
      reason: "a file that no longer exists",
    };
    const ruleAllowance: AllowedHit = { ...comment, category: "telemetry" };

    const result = findAddressHits({
      files: [{ path, text }],
      allowed,
      allowances: [comment, stale, ruleAllowance],
    });

    expect(result.hits.map((hit) => [hit.path, hit.line])).toEqual([[path, 2]]);
    expect(result.unusedAllowances).toEqual([stale]);
  });

  it("a file name like config.json is not an address", () => {
    const text = [
      'const settings = "config.json";',
      'const doc = join(root, "README.md");',
      'const helperPath = path.join(directory, "ssh-askpass.sh");',
      'const library = "libtranscribe.so";',
      'Effect.withSpan("desktop.app");',
      'const key = t("chat.new");',
      'Image({ systemName: "checkmark.circle" });',
      '"server.host": serverConfig.host,',
      'const appId = "com.orbicient.code.dev";',
      "// `allocator.cc:217` names a file, not a host and port.",
    ].join("\n");

    expect(addressHits("apps/server/src/example.ts", text)).toEqual([]);
  });
});

describe("the dependency category", () => {
  const policy = readRepoJson("orbicient/dependency-policy.json") as DependencyPolicy;
  const manifest = (dependencies: Record<string, string>) => ({
    path: "apps/web/package.json",
    text: JSON.stringify({ name: "@t3tools/web", dependencies }, null, 2),
  });

  it("a denied package fails", () => {
    const hits = findDependencyHits({
      manifests: [manifest({ effect: "1.0.0", "posthog-js": "1.0.0", "@sentry/react": "8.0.0" })],
      previousPackages: new Set(["effect", "posthog-js", "@sentry/react"]),
      policy,
    });

    expect(hits.map((hit) => [hit.category, hit.path])).toEqual([
      ["dependency", "apps/web/package.json"],
      ["dependency", "apps/web/package.json"],
    ]);
    expect(hits.map((hit) => hit.text).join("\n")).toMatch(/posthog-js[\s\S]*@sentry\/react/);
    expect(hits[0]?.line).toBeGreaterThan(0);
    expect(checkFails({ hits, unusedAllowances: [] })).toBe(true);
  });

  it("a new package is flagged with its name", () => {
    const hits = findDependencyHits({
      manifests: [
        manifest({ effect: "1.0.0", "left-pad": "1.3.0", "@t3tools/shared": "workspace:*" }),
        { path: "packages/shared/package.json", text: '{ "name": "@t3tools/shared" }' },
      ],
      previousPackages: new Set(["effect"]),
      policy,
    });

    expect(hits).toHaveLength(1);
    expect(hits[0]?.category).toBe("dependency");
    expect(hits[0]?.reason).toContain("left-pad");
  });

  it("an approved new package passes", () => {
    const approved: DependencyPolicy = {
      ...policy,
      approved: [
        { name: "left-pad", purpose: "pads strings", approvedOn: "2026-12-19" },
        { name: "posthog-js", purpose: "approval cannot lift a denial", approvedOn: "2026-12-19" },
      ],
    };
    const hits = findDependencyHits({
      manifests: [manifest({ effect: "1.0.0", "left-pad": "1.3.0", "posthog-js": "1.0.0" })],
      previousPackages: new Set(["effect"]),
      policy: approved,
    });

    expect(hits.map((hit) => hit.reason)).toEqual([
      expect.stringContaining("posthog-js is denied"),
    ]);
  });

  it("a new package hit names its purpose", () => {
    const hits = findDependencyHits({
      manifests: [manifest({ effect: "1.0.0", "left-pad": "1.3.0", "right-pad": "1.0.0" })],
      previousPackages: new Set(["effect"]),
      policy,
      descriptions: new Map([["left-pad", "String left pad"]]),
    });

    expect(hits.map((hit) => hit.reason)).toEqual([
      expect.stringMatching(/left-pad.*String left pad/),
      expect.stringMatching(/right-pad.*no description available/),
    ]);
  });

  it("the policy denies the known tracking libraries", () => {
    const approvedNames = Object.fromEntries(policy.approved.map((entry) => [entry.name, "1.0.0"]));
    expect(
      findDependencyHits({
        manifests: [manifest(approvedNames)],
        previousPackages: new Set(),
        policy,
      }),
    ).toEqual([]);
    expect(policy.deny).toEqual([
      "@clerk/*",
      "expo-observe",
      "expo-notifications",
      "@sentry/*",
      "posthog-*",
      "@axiom*",
      "@opentelemetry/exporter-*",
      "@vercel/analytics",
      "@segment/*",
      "mixpanel*",
      "amplitude*",
      "@datadog/*",
      "statsig*",
      "launchdarkly*",
      "bugsnag*",
      "rollbar*",
      "logrocket*",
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

  it("lists every hit line by line under its category, then the total", () => {
    const report = formatCheckReport({
      hits: [hit("connect", "apps/web/b.ts", 1), hit("telemetry", "apps/server/c.ts", 7)],
      unusedAllowances: [],
      filesScanned: 50,
    });

    const text = report.lines.join("\n");
    expect(text).toContain("connect (1)");
    expect(text).toContain("  apps/web/b.ts:1  [a reason]  text on line 1");
    expect(text).toContain("  apps/server/c.ts:7  [a reason]  text on line 7");
    expect(report.lines.at(-1)).toBe("\n2 forbidden hits in 2 files (50 files scanned).");
    expect(report.fails).toBe(true);
  });

  it("passes with no hits, and fails on an unused allowance", () => {
    const allowance = {
      path: "apps/server/src/gone.ts",
      category: "telemetry" as const,
      pattern: /posthog/,
      reason: "The code it excused was deleted",
    };

    const clean = formatCheckReport({ hits: [], unusedAllowances: [], filesScanned: 5 });
    const stale = formatCheckReport({ hits: [], unusedAllowances: [allowance], filesScanned: 5 });

    expect(clean.fails).toBe(false);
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
      files: [{ path, text: "Put a `.ts` file in `~/.t3/workflows/`." }],
      rules: FORBIDDEN_RULES,
      allowed: [],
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

describe("T3 Code's command name, branch prefix and build metadata", () => {
  const hitsIn = (path: string, lines: ReadonlyArray<string>) =>
    findForbiddenHits({
      files: [{ path, text: lines.join("\n") }],
      rules: FORBIDDEN_RULES,
      allowed: [],
    }).hits;

  it("looking up, naming or printing the t3 command fails in shipped code", () => {
    const lines = [
      'T3_SYSTEM_EXECUTABLE="$(command -v t3 2>/dev/null || true)"',
      'if [ "$T3_SYSTEM_VERSION" = "t3 v$T3_ARCHIVE_VERSION" ]; then',
      'if (installBinDir !== undefined) candidates.add(path.join(installBinDir, "t3"));',
      'const candidate = path.join(directory || cwd, "t3");',
      'if (path.isAbsolute(launcher) && path.basename(launcher) === "t3") {',
      'const launcherName = platform === "win32" ? "t3.cmd" : "t3";',
      'shimPath: path.join(directory, "t3.cmd"),',
      '        "t3",',
      "`Check that \\`which -a t3\\` lists no older t3`,",
      "? `\\x1b[1mt3\\x1b[0m \\x1b[2mv\\x1b[0m\\x1b[1m${version}\\x1b[0m\\n`",
      'const cli = Command.make("t3", flags);',
    ];
    const hits = hitsIn("apps/server/src/cloud/launchers.ts", lines).filter(
      (hit) => hit.category === "t3-identity",
    );

    expect(hits.map((hit) => hit.line)).toEqual(lines.map((_, index) => index + 1));
  });

  it("Orbicient's command, the runtime's own executable and other t3 names pass the command check", () => {
    const hits = hitsIn("apps/server/src/cloud/launchers.ts", [
      'ORBICIENT_SYSTEM_EXECUTABLE="$(command -v orbicient 2>/dev/null || true)"',
      'if [ "$VERSION" = "orbicient v$T3_ARCHIVE_VERSION" ]; then',
      'const candidate = path.join(directory || cwd, "orbicient");',
      'const launcherName = platform === "win32" ? "orbicient.cmd" : "orbicient";',
      '[ -x "$T3_RUNTIME_DIR/t3" ] && echo ready',
      'RUNNER_FILE="$STATE_DIR/run-t3.sh"',
      'binding: { owner: "t3" as const, key },',
      'const root = mkdtempSync(join(tmpdir(), "t3-ssh-runner-"));',
      "`\\x1b[1morbicient\\x1b[0m`",
    ]).filter((hit) => hit.category === "t3-identity");

    expect(hits).toEqual([]);
  });

  it("a command that runs or installs T3's npm package, or a t3@ label, fails in shipped code", () => {
    const lines = [
      "return `npm install --global --prefix ${quote(installation.prefix)} t3@${targetVersion}`;",
      "return `${runner} t3@${targetVersion}`;",
      'return channel === undefined ? "t3" : `t3@${channel}`;',
      'const hint = "Run npx t3 serve to start it.";',
      'const hint = "pnpm dlx t3 serve";',
      'const hint = "bunx t3@nightly serve";',
      'const command = "npm i -g t3";',
      "return `Service updated · t3@${packageJson.version}`;",
      "throw new Error(`Selected t3@${version} runtime is missing or incomplete.`);",
      'const pinned = "t3@1.2.3";',
      'const track = "t3@latest";',
    ];
    const hits = hitsIn("apps/server/src/cli/hints.ts", lines).filter(
      (hit) => hit.category === "t3-identity",
    );

    expect(hits.map((hit) => hit.line)).toEqual(lines.map((_, index) => index + 1));
  });

  it("Orbicient's own commands and labels and T3's scoped packages pass the package check", () => {
    const hits = hitsIn("apps/server/src/cli/hints.ts", [
      "return `orbicient ${input.subcommand}`;",
      "return `Service updated · orbicient@${packageJson.version}`;",
      'import * as Git from "@t3tools/shared/git";',
      'const scoped = "@t3tools/contracts@1.2.3";',
      'const remote = "git@github.com:example/t3.git";',
      '"--filter=t3",',
      "const dir = `${home}/runtime/versions/${version}/t3`;",
    ]).filter((hit) => hit.category === "t3-identity");

    expect(hits).toEqual([]);
  });

  it("a t3 branch-name default fails in shipped code", () => {
    const lines = [
      'branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("t3"))),',
      'export const WORKTREE_BRANCH_PREFIX = "t3";',
      "const preferred = `t3code/pr-${pullRequest.number}/${suffix}`;",
      "const flat = `t3code-pr-${pullRequest.number}-${suffix}`;",
      'export const MOVED_BRANCH_PREFIX = "t3code/moved/";',
      "return `t3code/pr-${input.pullRequestId}/${sanitizeBranchFragment(input.headBranch)}`;",
    ];
    const hits = hitsIn("apps/server/src/git/branches.ts", lines).filter(
      (hit) => hit.category === "t3-identity",
    );

    expect(hits.map((hit) => hit.line)).toEqual(lines.map((_, index) => index + 1));
  });

  it("Orbicient's branch prefix and T3's branch names in tests and docs pass the branch check", () => {
    const shipped = hitsIn("apps/server/src/git/branches.ts", [
      'branchNamePrefix: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed("orbicient"))),',
      'export const WORKTREE_BRANCH_PREFIX = "orbicient";',
      "const preferred = `orbicient/pr-${pullRequest.number}/${suffix}`;",
      'export const MOVED_BRANCH_PREFIX = "orbicient/moved/";',
      "const legacy = /^(?:orbicient|t3code)[/-]pr-\\d+[/-]/u;",
    ]).filter((hit) => hit.category === "t3-identity");
    const test = hitsIn("apps/server/src/git/GitManager.test.ts", [
      'expect(result.branch).toBe("t3code/pr-94/main");',
    ]).filter((hit) => hit.category === "t3-identity");

    expect([...shipped, ...test]).toEqual([]);
  });

  it("T3's company or site in the app's build metadata fails", () => {
    const lines = ['    author: "T3 Tools",', '    homepage: "https://t3.codes",'];
    const hits = hitsIn("scripts/build-desktop-artifact.ts", lines).filter(
      (hit) => hit.category === "t3-name",
    );

    expect(hits.map((hit) => hit.line)).toEqual([1, 2]);
  });

  it("T3's name printed to a terminal fails, even in code", () => {
    const lines = [
      '  "\\x1b[1;32m→\\x1b[0m \\x1b[1;36mt3code\\x1b[0m \\x1b[1;34mgit:(\\x1b[1;31mmain\\x1b[1;34m)\\x1b[0m ";',
      '  "→ t3code git:(main) ✗ ";',
    ];
    const hits = hitsIn("apps/web/src/components/settings/SettingsFontPreviews.tsx", lines).filter(
      (hit) => hit.category === "t3-name",
    );

    expect(hits.map((hit) => hit.line)).toEqual([1, 2]);
  });

  it("Orbicient in a terminal sample and T3's internal t3code names pass", () => {
    const hits = hitsIn("apps/web/src/components/settings/SettingsFontPreviews.tsx", [
      '  "\\x1b[1;32m→\\x1b[0m \\x1b[1;36morbicient\\x1b[0m \\x1b[1;34mgit:(\\x1b[1;31mmain\\x1b[1;34m)\\x1b[0m ";',
      "// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the font",
      'const KEY = "t3code:theme";',
    ]).filter((hit) => hit.category === "t3-name");

    expect(hits).toEqual([]);
  });
});

describe("another app's folder built from pieces", () => {
  const folderHits = (lines: ReadonlyArray<string>) =>
    findForbiddenHits({
      files: [{ path: "packages/provider-opencode/src/server/paths.ts", text: lines.join("\n") }],
      rules: FORBIDDEN_RULES,
      allowed: [],
    }).hits.filter((hit) => hit.category === "other-app-folders");

  it("fails on a config, state or data folder joined from pieces", () => {
    const lines = [
      'const configFile = join(home, ".config", "opencode", "service.json");',
      'const STATE_SEGMENTS = [".local", "state", "opencode"];',
      'const data = path.join(homeDir, ".local", "share", "opencode");',
      'const codex = path.join(os.homedir(), ".codex");',
      'const support = path.join(home, "Library", "Application Support", "Cursor");',
      'const state = join(xdgStateHome ?? join(home, ".local/state"), "opencode", "service.json");',
      'const cache = join(home, ".cache", "some-tool");',
      'const other = path.join(yield* HostProcess.HomeDirectory, ".someapp");',
    ];

    expect([...new Set(folderHits(lines).map((hit) => hit.line))]).toEqual(
      lines.map((_, index) => index + 1),
    );
  });

  it("Orbicient's own folders and the command folder pass", () => {
    expect(
      folderHits([
        'const bin = path.join(home, ".local", "bin");',
        'const own = join(home, ".config", "orbicient");',
        'const state = [".local", "state", "orbicient"];',
        'const support = path.join(home, "Library", "Application Support", "Orbicient");',
        'const data = path.join(yield* HostProcess.HomeDirectory, ".orbicient");',
      ]),
    ).toEqual([]);
  });
});

describe("isScannedPath", () => {
  it("scans code, config and docs, and skips tests, fixtures and vendored code", () => {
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
    expect(isScannedPath("docs/user/telemetry.md")).toBe(true);
    expect(isScannedPath(".repos/effect/packages/effect/src/index.ts")).toBe(false);
    expect(isScannedPath("scripts/forbidden-patterns-check.ts")).toBe(false);
    expect(isScannedPath("orbicient/allowed-addresses.json")).toBe(false);
    expect(isScannedPath("orbicient/dependency-policy.json")).toBe(false);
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
