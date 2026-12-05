import { describe, expect, it } from "vite-plus/test";

import {
  FORBIDDEN_RULES,
  findForbiddenHits,
  isScannedPath,
  type ForbiddenRule,
} from "./forbidden-patterns-check.ts";

describe("findForbiddenHits", () => {
  it("reports the category, file and line of each forbidden pattern", () => {
    const hits = findForbiddenHits({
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
    const rule: ForbiddenRule = {
      category: "other-app-folders",
      pattern: /\.claude\//,
      reason: "Opens Claude's home folder",
    };
    const text = 'const transcript = join(home, ".claude/projects");\n';

    const hits = findForbiddenHits({
      files: [
        { path: "apps/server/src/allowed.ts", text },
        { path: "apps/server/src/other.ts", text },
      ],
      rules: [rule],
      allowed: [
        {
          path: "apps/server/src/allowed.ts",
          pattern: rule.pattern,
          reason: "Reads the transcript of a session it launched",
        },
      ],
    });

    expect(hits.map((hit) => hit.path)).toEqual(["apps/server/src/other.ts"]);
  });

  it("catches each kind of finding from the investigation", () => {
    const examples = [
      ['readJson(Credentials, path.join(configDir, ".credentials.json"))', "other-app-secrets"],
      ['keychainService: "Chrome Safe Storage",', "other-app-secrets"],
      ['"user-agent": `claude-cli/${version} (external, cli)`,', "private-endpoints"],
      ["HttpClientRequest.get(`${API_BASE}/api/oauth/usage`)", "private-endpoints"],
      ['"https://raw.githubusercontent.com/pingdotgg/t3code/main/model-manifest.json"', "t3-fetch"],
      ['url: "https://u.expo.dev/d763fcb8-d37c-41ea-a773-b54a0ab4a454",', "t3-fetch"],
    ] as const;

    for (const [line, category] of examples) {
      const hits = findForbiddenHits({
        files: [{ path: "apps/server/src/example.ts", text: line }],
        rules: FORBIDDEN_RULES,
        allowed: [],
      });
      expect(hits.map((hit) => hit.category)).toContain(category);
    }
  });
});

describe("isScannedPath", () => {
  it("scans code and config, and skips tests, fixtures, prose and vendored code", () => {
    expect(isScannedPath("apps/server/src/telemetry/AnalyticsService.ts")).toBe(true);
    expect(isScannedPath(".github/workflows/release.yml")).toBe(true);
    expect(isScannedPath("apps/mobile/app.config.ts")).toBe(true);

    expect(isScannedPath("apps/server/src/telemetry/AnalyticsService.test.ts")).toBe(false);
    expect(isScannedPath("apps/web/src/__fixtures__/thread.json")).toBe(false);
    expect(isScannedPath("docs/user/telemetry.md")).toBe(false);
    expect(isScannedPath(".repos/effect/packages/effect/src/index.ts")).toBe(false);
    expect(isScannedPath("scripts/forbidden-patterns-check.ts")).toBe(false);
  });
});
