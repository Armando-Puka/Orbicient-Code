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

/** A line in one file that may match a rule on purpose, and the decision that allows it. */
export interface AllowedHit {
  readonly path: string;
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
  { category: "other-app-secrets", pattern: /@napi-rs\/keyring/, reason: "direct Keychain access" },
  { category: "other-app-secrets", pattern: /sessionSecret/, reason: "Expo's saved login" },
  {
    category: "other-app-secrets",
    pattern: /opencode\.db/,
    reason: "OpenCode's database, which holds its API key",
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
    pattern: /api2\.cursor\.sh|exchange_user_api_key/,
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
];

export const ALLOWED_HITS: ReadonlyArray<AllowedHit> = [];

// Prose (docs, README, the evals' example prompts) is rewritten in PR 3 and joins the
// scan then; the marketing and docs sites and T3's relay are deleted outright.
const SKIPPED_FOLDERS = [
  ".repos/",
  "docs/",
  "evals/",
  "apps/marketing/",
  "apps/docs/",
  "infra/relay/",
];

const THIS_CHECK = [
  "scripts/forbidden-patterns-check.ts",
  "scripts/forbidden-patterns-check.test.ts",
];

/** Whether a repo-relative path is shipped code or config this check reads. */
export function isScannedPath(path: string): boolean {
  if (THIS_CHECK.includes(path)) return false;
  for (const folder of SKIPPED_FOLDERS) {
    if (path.startsWith(folder)) return false;
  }
  if (path.includes("node_modules/")) return false;
  if (path.includes("/__fixtures__/") || path.includes("/fixtures/")) return false;
  if (path.includes("/__snapshots__/") || path.endsWith(".snap")) return false;

  const fileName = path.slice(path.lastIndexOf("/") + 1);
  if (fileName.includes(".test.")) return false;
  if (fileName.endsWith(".md") || fileName.endsWith(".mdx")) return false;
  if (fileName === "pnpm-lock.yaml") return false;
  return true;
}

/** Finds every line that matches a forbidden rule and is not explicitly allowed. */
export function findForbiddenHits(input: {
  readonly files: ReadonlyArray<{ readonly path: string; readonly text: string }>;
  readonly rules: ReadonlyArray<ForbiddenRule>;
  readonly allowed: ReadonlyArray<AllowedHit>;
}): Array<ForbiddenHit> {
  const hits: Array<ForbiddenHit> = [];

  for (const file of input.files) {
    const lines = file.text.split("\n");

    for (let index = 0; index < lines.length; index++) {
      const lineText = lines[index] ?? "";

      for (const rule of input.rules) {
        if (!rule.pattern.test(lineText)) continue;

        const isAllowed = input.allowed.some(
          (entry) => entry.path === file.path && entry.pattern.test(lineText),
        );
        if (isAllowed) continue;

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

  return hits;
}

const listRepoFiles = Effect.fn("forbiddenPatterns.listRepoFiles")(function* (cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
          cwd,
        }),
      );
      return yield* Stream.mkString(Stream.decodeText(handle.stdout));
    }),
  );
  return output.split("\0").filter((path) => path !== "");
});

const runCheck = Effect.fn("forbiddenPatterns.run")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));

  const scannedPaths = (yield* listRepoFiles(repoRoot)).filter(isScannedPath);
  const files: Array<{ path: string; text: string }> = [];
  for (const relativePath of scannedPaths) {
    const text = yield* fs
      .readFileString(path.join(repoRoot, relativePath))
      .pipe(Effect.orElseSucceed(() => ""));
    // Binary files (images, fonts) hold NUL bytes; they cannot contain these patterns.
    if (text.includes("\u0000")) continue;
    files.push({ path: relativePath, text });
  }

  const hits = findForbiddenHits({ files, rules: FORBIDDEN_RULES, allowed: ALLOWED_HITS });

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
  if (hits.length > 0) {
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
