#!/usr/bin/env node
// Fails while the code still holds something Orbicient Code must never ship: reads of
// other apps' secrets or folders, private provider endpoints, telemetry, or fetches
// from T3's servers.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type ForbiddenCategory =
  | "other-app-secrets"
  | "private-endpoints"
  | "other-app-folders"
  | "telemetry"
  | "t3-fetch";

export interface ForbiddenRule {
  readonly category: ForbiddenCategory;
  readonly pattern: RegExp;
  readonly reason: string;
}

/** A line in one file that may match one category on purpose, and the decision that allows it. */
export interface AllowedHit {
  readonly path: string;
  readonly category: ForbiddenCategory;
  readonly pattern: RegExp;
  readonly reason: string;
}

export interface ForbiddenHit {
  readonly category: ForbiddenCategory;
  readonly path: string;
  readonly line: number;
  readonly text: string;
  readonly reason: string;
}

const CATEGORY_TITLES: Record<ForbiddenCategory, string> = {
  "other-app-secrets": "Reads another app's saved secrets",
  "private-endpoints": "Calls a provider's private endpoint or pretends to be another client",
  "other-app-folders": "Opens another app's home folder",
  telemetry: "Sends usage or crash data off the machine",
  "t3-fetch": "Fetches from or updates to T3's servers",
};

export const FORBIDDEN_RULES: ReadonlyArray<ForbiddenRule> = [
  {
    category: "other-app-secrets",
    pattern: /\.credentials\.json|\.claude\.json/,
    reason: "Claude Code's saved login or account file",
  },
  {
    category: "other-app-secrets",
    pattern: /claudeAiOauth|oauthAccount/,
    reason: "Claude Code's token and account fields",
  },
  {
    category: "other-app-secrets",
    pattern: /Safe Storage/,
    reason: "a browser's cookie key in the Keychain",
  },
  {
    category: "other-app-secrets",
    pattern: /Cookies\.binarycookies|cookies\.sqlite/,
    reason: "a browser's cookie database",
  },
  { category: "other-app-secrets", pattern: /@napi-rs\/keyring/, reason: "direct Keychain access" },
  { category: "other-app-secrets", pattern: /sessionSecret/, reason: "Expo's saved login" },
  {
    category: "other-app-secrets",
    pattern: /["'`/]auth\.json["'`]/,
    reason: "Codex's saved login, even when its path is built in pieces",
  },
  {
    category: "other-app-secrets",
    pattern: /opencode\.db/,
    reason: "OpenCode's database, which holds its API key",
  },
  {
    category: "other-app-secrets",
    pattern:
      /security find-generic-password|secret-tool|\bkeytar\b|Claude Code-credentials|cursor-access-token/,
    reason: "another app's Keychain or keyring item",
  },
  {
    category: "other-app-secrets",
    pattern: /oauth_creds\.json|google_accounts\.json|kiro-auth-token|claude_desktop_config\.json/,
    reason: "Gemini's, Kiro's or Claude Desktop's saved login or config",
  },
  {
    category: "other-app-secrets",
    pattern: /Login Data|key4\.db|logins\.json|encrypted_key|saltysalt|state\.vscdb|cursorAuth/,
    reason: "a browser's or the Cursor app's saved passwords or login store",
  },
  {
    category: "private-endpoints",
    pattern:
      /chatgpt\.com\/backend-api|cloudcode-pa\.googleapis\.com|copilot_internal|claude\.ai\/api/,
    reason: "a provider's private web or IDE endpoint",
  },
  {
    category: "private-endpoints",
    pattern: /codex_cli_rs|GeminiCLI\//,
    reason: "claims to be the Codex or Gemini CLI",
  },
  {
    category: "other-app-folders",
    pattern:
      /\.config\/opencode|\.local\/share\/opencode|["'`/]\.(aws|copilot|mozilla)["'`/]|Application Support\/(Cursor|Claude|Google\/Chrome)/,
    reason: "another app's config or data folder",
  },
  {
    category: "private-endpoints",
    pattern: /\/api\/oauth\/usage|reset_rate_limits|oauth-2025-04-20/,
    reason: "Anthropic's private account endpoints",
  },
  {
    category: "private-endpoints",
    pattern: /claude-cli\//,
    reason: "claims to be the Claude Code CLI",
  },
  {
    category: "private-endpoints",
    pattern: /api2\.cursor\.sh|exchange_user_api_key|DashboardService|x-cursor-client-type/,
    reason: "Cursor's private dashboard endpoints",
  },
  {
    category: "private-endpoints",
    pattern: /zen\/go\/v1\/usage/,
    reason: "OpenCode's private usage endpoint",
  },
  {
    category: "private-endpoints",
    pattern: /cliproxy/i,
    reason: "a proxy to providers' private endpoints",
  },
  {
    category: "other-app-folders",
    pattern: /["'`/]\.(claude|codex|cursor|gemini|grok|expo|pi|kiro)["'`/]/,
    reason: "another app's home folder",
  },
  {
    category: "other-app-folders",
    pattern: /resolveClaudeHomePath\(/,
    reason: "resolves Claude Code's home folder, which may be handed to Claude Code but never read",
  },
  {
    category: "other-app-folders",
    pattern: /session_index\.jsonl|installed_plugins\.json|mcp-disabled\.json|cli-config\.json/,
    reason: "a file inside another app's folder",
  },
  {
    category: "telemetry",
    pattern: /ingest\.t3\.codes|phc_[A-Za-z0-9]{20,}/,
    reason: "T3's product analytics",
  },
  {
    category: "telemetry",
    pattern: /T3CODE_TELEMETRY|anonymous-id|analytics[-.]device-id/,
    reason: "analytics switches and install IDs",
  },
  { category: "telemetry", pattern: /expo-observe/, reason: "mobile crash reporting" },
  {
    category: "telemetry",
    pattern: /api\.axiom\.co|x-axiom-dataset/i,
    reason: "traces sent to Axiom",
  },
  {
    category: "telemetry",
    pattern: /Otlp(Tracer|Metrics|Logger)|OTEL_EXPORTER_OTLP|T3CODE_OTLP_|OTLP_TRACES/,
    reason: "trace and metric exporters",
  },
  { category: "t3-fetch", pattern: /pingdotgg/, reason: "T3's GitHub organisation" },
  { category: "t3-fetch", pattern: /registry\.npmjs\.org\/t3\b/, reason: "T3's npm package" },
  { category: "t3-fetch", pattern: /u\.expo\.dev/, reason: "T3's mobile update server" },
  { category: "t3-fetch", pattern: /pinglabs/, reason: "T3's remote build cache" },
  { category: "t3-fetch", pattern: /t3\.codes\/install/, reason: "T3's install script" },
];

export const ALLOWED_HITS: ReadonlyArray<AllowedHit> = [
  {
    path: "scripts/mobile-native-static-check.ts",
    category: "other-app-folders",
    pattern: /^\s*"\.expo",$/,
    reason: "the mobile app's own build folder in an exclusion list, not Expo's home folder",
  },
  {
    path: "packages/provider-cursor/src/server/textGeneration.ts",
    category: "other-app-folders",
    pattern: /\.cursor\/sandbox\.json/,
    reason:
      "an existence check only, never a read: refuses text generation that a custom Cursor sandbox could widen beyond its workspace",
  },
  {
    path: "patches/@cursor__sdk@1.5.4.patch",
    category: "other-app-folders",
    pattern: /./,
    reason: "Cursor's own SDK code, quoted whole on each line of this patch to it",
  },
  {
    path: "patches/@cursor__sdk@1.5.4.patch",
    category: "private-endpoints",
    pattern: /./,
    reason: "Cursor's own SDK talking to Cursor's servers, quoted inside this patch to it",
  },
  {
    path: "patches/@cursor__sdk@1.5.4.patch",
    category: "other-app-secrets",
    pattern: /./,
    reason: "Cursor's own SDK reading its own saved login, quoted inside this patch to it",
  },
  {
    path: "apps/server/src/provider/antigravityUsageLimits.ts",
    category: "other-app-folders",
    pattern: /^\s*"\.gemini",$/,
    reason: "a .gemini folder inside Orbicient's own private Antigravity profile, not the user's",
  },
  {
    path: "apps/server/src/textGeneration/AntigravityTextGeneration.ts",
    category: "other-app-folders",
    pattern: /path\.join\(root, "\.gemini"/,
    reason: "folders Antigravity creates inside a throwaway workspace, not the user's ~/.gemini",
  },
  {
    path: "apps/server/src/provider/Drivers/AntigravitySkills.ts",
    category: "other-app-folders",
    pattern: /path\.resolve\(input\.cwd, "\.gemini"/,
    reason: "a project's own .gemini/skills folder inside the user's repository",
  },
  {
    path: "packages/provider-cursor/src/server/skills.ts",
    category: "other-app-folders",
    pattern: /path\.join\(base, "\.(cursor|codex|claude)", "skills"\), scope: "project"/,
    reason: "a project's own skill folders inside the user's repository; home folders are not read",
  },
  {
    path: "packages/provider-fx/src/server/skills.ts",
    category: "other-app-folders",
    pattern: /\{ relative: "\.(codex|claude)\/skills", rank: 2 \}/,
    reason:
      "workspace skill folders, scanned from the workspace up to but not including HOME; home folders are not read",
  },
  {
    path: "apps/server/src/provider/antigravityAuthSupport.ts",
    category: "other-app-folders",
    pattern: /so it runs with a private home/,
    reason: "a comment explaining why Antigravity runs with a private home",
  },
  {
    path: "apps/server/src/provider/acp/AntigravityTurnOutcome.ts",
    category: "private-endpoints",
    pattern: /domain: Schema\.Literal\("cloudcode-pa\.googleapis\.com"\)/,
    reason: "matches the domain in an error Antigravity reports, never a request",
  },
  {
    path: "apps/server/src/provider/Drivers/ClaudeHome.ts",
    category: "other-app-folders",
    pattern: /Application Support\/ClaudeCode\/managed-mcp\.json/,
    reason:
      "an existence check only, never a read: Claude Code refuses --strict-mcp-config when an administrator's managed MCP file exists",
  },
  {
    path: "evals/mcp-tool-use/run.ts",
    category: "other-app-folders",
    pattern: /Base directory for this skill: ~\/\.claude\/skills\//,
    reason: "simulated tool output shown to the model under test, never a read",
  },
];

// Prose (docs, README) joins the scan once it is rewritten.
// The marketing and docs sites and T3's relay server are not part of the app.
const SKIPPED_FOLDERS = [".repos/", "docs/", "apps/marketing/", "apps/docs/", "infra/relay/"];

const CHECK_FILE = "scripts/forbidden-patterns-check.ts";

/** Whether a repo-relative path is shipped code or config this check reads. */
export function isScannedPath(path: string): boolean {
  if (path === CHECK_FILE) return false;
  for (const folder of SKIPPED_FOLDERS) {
    if (path.startsWith(folder)) return false;
  }
  if (path.includes("node_modules/")) return false;
  // The evals' cases are example prompts; their code is scanned.
  if (path.startsWith("evals/") && (path.includes("/cases/") || path.endsWith("/cases.ts"))) {
    return false;
  }
  if (path.includes("/__fixtures__/") || path.includes("/fixtures/")) return false;
  if (path.includes("/__snapshots__/") || path.endsWith(".snap")) return false;
  if (path.includes("/testkit/") || path.includes("/testing/")) return false;

  const fileName = path.slice(path.lastIndexOf("/") + 1);
  if (fileName.includes(".test.") || fileName.includes(".e2e.") || fileName.includes(".spec.")) {
    return false;
  }
  if (fileName.endsWith(".md") || fileName.endsWith(".mdx")) return false;
  if (fileName === "pnpm-lock.yaml") return false;
  return true;
}

// `search` keeps no state between calls, unlike `test` on a pattern with the g flag.
const matches = (pattern: RegExp, text: string): boolean => text.search(pattern) !== -1;

/** Finds every line that matches a forbidden rule and is not allowed, plus allowances nothing used. */
export function findForbiddenHits(input: {
  readonly files: ReadonlyArray<{ readonly path: string; readonly text: string }>;
  readonly rules: ReadonlyArray<ForbiddenRule>;
  readonly allowed: ReadonlyArray<AllowedHit>;
}): { hits: Array<ForbiddenHit>; unusedAllowances: Array<AllowedHit> } {
  const hits: Array<ForbiddenHit> = [];
  const usedAllowances = new Set<AllowedHit>();

  for (const file of input.files) {
    const lines = file.text.split("\n");

    for (let index = 0; index < lines.length; index++) {
      const lineText = lines[index] ?? "";

      for (const rule of input.rules) {
        if (!matches(rule.pattern, lineText)) continue;

        const allowance = input.allowed.find(
          (entry) =>
            entry.path === file.path &&
            entry.category === rule.category &&
            matches(entry.pattern, lineText),
        );
        if (allowance !== undefined) {
          usedAllowances.add(allowance);
          continue;
        }

        hits.push({
          category: rule.category,
          path: file.path,
          line: index + 1,
          text: lineText.trim().slice(0, 160),
          reason: rule.reason,
        });
      }
    }
  }

  const unusedAllowances = input.allowed.filter((entry) => !usedAllowances.has(entry));
  return { hits, unusedAllowances };
}

const listRepoFiles = Effect.fn("forbiddenPatterns.listRepoFiles")(function* (cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [output, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
          cwd,
        }),
      );
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        {
          concurrency: 2,
        },
      );
    }),
  );
  return { paths: output.split("\0").filter((path) => path !== ""), exitCode };
});

const runCheck = Effect.fn("forbiddenPatterns.run")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));

  const listing = yield* listRepoFiles(repoRoot);
  if (listing.exitCode !== 0) {
    yield* Console.error(
      `git could not list the files (exit ${listing.exitCode}); nothing was checked.`,
    );
    yield* Effect.sync(() => (process.exitCode = 1));
    return;
  }

  const files: Array<{ path: string; text: string }> = [];
  for (const relativePath of listing.paths.filter(isScannedPath)) {
    const read = yield* fs.readFileString(path.join(repoRoot, relativePath)).pipe(Effect.option);
    // Deleted files and folders cannot be read; they hold nothing to check.
    if (read._tag === "None") continue;
    // Binary files (images, fonts) hold NUL bytes; they cannot contain these patterns.
    if (read.value.includes("\u0000")) continue;
    files.push({ path: relativePath, text: read.value });
  }
  if (files.length === 0) {
    yield* Console.error("No files were scanned; nothing was checked.");
    yield* Effect.sync(() => (process.exitCode = 1));
    return;
  }

  const { hits, unusedAllowances } = findForbiddenHits({
    files,
    rules: FORBIDDEN_RULES,
    allowed: ALLOWED_HITS,
  });

  for (const category of Object.keys(CATEGORY_TITLES) as Array<ForbiddenCategory>) {
    const categoryHits = hits.filter((hit) => hit.category === category);
    yield* Console.log(`\n${category} (${categoryHits.length}) — ${CATEGORY_TITLES[category]}`);
    for (const hit of categoryHits) {
      yield* Console.log(`  ${hit.path}:${hit.line}  [${hit.reason}]  ${hit.text}`);
    }
  }

  const fileCount = new Set(hits.map((hit) => hit.path)).size;
  yield* Console.log(
    `\n${hits.length} forbidden hits in ${fileCount} files (${files.length} files scanned).`,
  );
  for (const entry of unusedAllowances) {
    yield* Console.log(
      `Unused allowance (delete it): ${entry.path} ${entry.category} ${entry.pattern} — ${entry.reason}`,
    );
  }
  if (hits.length > 0 || unusedAllowances.length > 0) {
    yield* Effect.sync(() => (process.exitCode = 1));
  }
});

const command = Command.make("forbidden-patterns-check", {}, () => runCheck()).pipe(
  Command.withDescription(
    "List code that reads other apps' secrets or folders, calls private provider endpoints, sends telemetry, or fetches from T3; fail while any remain.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
