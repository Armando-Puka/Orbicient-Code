// @effect-diagnostics nodeBuiltinImport:off - Runs the real check as a child process to prove a git failure is not a pass.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { describe, expect, it } from "vite-plus/test";

import {
  FORBIDDEN_RULES,
  REPORT_ONLY_CATEGORIES,
  checkFails,
  findForbiddenHits,
  formatCheckReport,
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

  it("counts Connect hits without failing while the category is report only", () => {
    const hits = [hitIn("connect"), hitIn("connect")];

    expect(checkFails({ hits, unusedAllowances: [], reportOnly: REPORT_ONLY_CATEGORIES })).toBe(
      false,
    );
    expect(checkFails({ hits, unusedAllowances: [], reportOnly: new Set() })).toBe(true);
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

describe("formatCheckReport", () => {
  const hit = (category: ForbiddenHit["category"], path: string, line: number): ForbiddenHit => ({
    category,
    path,
    line,
    text: `text on line ${line}`,
    reason: "a reason",
  });

  it("counts report-only hits per file, and lists only failing hits line by line, last", () => {
    const report = formatCheckReport({
      hits: [
        hit("connect", "apps/web/b.ts", 1),
        hit("connect", "apps/web/a.ts", 4),
        hit("connect", "apps/web/b.ts", 9),
        hit("telemetry", "apps/server/c.ts", 7),
      ],
      unusedAllowances: [],
      reportOnly: new Set(["connect"]),
      filesScanned: 50,
    });

    const text = report.lines.join("\n");
    expect(text).toContain("  apps/web/a.ts  1 hits\n  apps/web/b.ts  2 hits");
    expect(text).not.toContain("text on line 9");
    expect(text).toContain("  apps/server/c.ts:7  [a reason]  text on line 7");
    expect(text.indexOf("apps/web/a.ts")).toBeLessThan(text.indexOf("apps/server/c.ts:7"));
    expect(report.lines.at(-2)).toBe("\n1 forbidden hits in 1 files (50 files scanned).");
    expect(report.lines.at(-1)).toBe("3 report-only hits in 2 files (connect), not failing yet.");
    expect(report.fails).toBe(true);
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
