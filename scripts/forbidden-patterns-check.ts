#!/usr/bin/env node
// Fails while the code still holds something Orbicient Code must never ship: reads of
// other apps' secrets or folders, private provider endpoints, telemetry, fetches from
// T3's servers, T3 Connect, or names taken from T3. A report-only category is listed but
// does not fail yet.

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
  | "t3-fetch"
  | "connect"
  | "t3-name";

export interface ForbiddenRule {
  readonly category: ForbiddenCategory;
  readonly pattern: RegExp;
  readonly reason: string;
}

/**
 * A line that may match one category on purpose, and the decision that allows it. A path ending
 * in "/" covers every file in that folder.
 */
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
  connect: "Uses T3 Connect: its sign-in, relay, tunnels, hosted app, guest links or phone push",
  "t3-name": "Names Orbicient after T3",
};

/** Categories still being removed: their hits are listed but do not fail the check. */
export const REPORT_ONLY_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set(["t3-name"]);

/** Categories also checked in prose (docs and Markdown); the rest read code only for now. */
export const PROSE_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set(["t3-name"]);

/** Categories whose rules also run on each scanned file's own path. */
export const PATH_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set(["t3-name"]);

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
    pattern: /["'`/]\.(claude|codex|cursor|gemini|grok|expo|pi|kiro|fx)["'`/]/,
    reason: "another app's home folder",
  },
  {
    category: "other-app-folders",
    pattern: /models_cache\.json|remote-settings\.json/,
    reason: "Codex's model cache or Claude Code's cached org policy, in their home folders",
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
  { category: "other-app-folders", pattern: /\.kimi-code/, reason: "Kimi Code's home folder" },
  {
    category: "other-app-folders",
    pattern: /forgejo-cli/,
    reason: "the Forgejo CLI's folder, where it keeps its saved logins",
  },
  {
    category: "other-app-folders",
    pattern: /com\.pais\.handy/,
    reason: "the Handy app's folder and its downloaded speech models",
  },
  {
    category: "other-app-folders",
    pattern: /\.cache\/huggingface/,
    reason: "Hugging Face's shared download cache",
  },
  {
    category: "other-app-folders",
    pattern: /vite-plus\/config\.json/,
    reason: "Vite+'s own config file",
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
  {
    category: "telemetry",
    pattern: /OTLPTraceExporter|OTLPMetricExporter|@opentelemetry\/exporter-/,
    reason: "OpenTelemetry's trace and metric exporters",
  },
  { category: "telemetry", pattern: /posthog/i, reason: "PostHog product analytics" },
  { category: "telemetry", pattern: /@sentry\//, reason: "Sentry crash reporting" },
  {
    category: "telemetry",
    pattern: /sendBeacon/,
    reason: "a browser beacon, which analytics use to send data as a page closes",
  },
  { category: "telemetry", pattern: /api\.segment\.io/, reason: "Segment analytics" },
  // Case-sensitive so it skips names like statSignature.
  {
    category: "telemetry",
    pattern: /[Ss]tatsig|STATSIG/,
    reason: "Statsig feature flags and analytics",
  },
  {
    category: "telemetry",
    pattern: /google\.com\/s2\/favicons/,
    reason: "Google's favicon service, which learns each site whose icon is shown",
  },
  { category: "t3-fetch", pattern: /pingdotgg/, reason: "T3's GitHub organisation" },
  { category: "t3-fetch", pattern: /registry\.npmjs\.org\/t3\b/, reason: "T3's npm package" },
  {
    category: "t3-fetch",
    pattern: /npx t3\b/,
    reason: "runs T3's npm package (`npx t3`, `npx t3@<version>`)",
  },
  { category: "t3-fetch", pattern: /u\.expo\.dev/, reason: "T3's mobile update server" },
  { category: "t3-fetch", pattern: /pinglabs/, reason: "T3's remote build cache" },
  { category: "t3-fetch", pattern: /t3\.codes\/install/, reason: "T3's install script" },
  {
    category: "t3-fetch",
    pattern: /t3\.codes\/schema/,
    reason: "T3's t3.json schema, which editors fetch from T3",
  },
  { category: "t3-fetch", pattern: /t3\.codes\/download/, reason: "T3's download page" },
  // The word boundary skips reversed IDs such as com.t3tools.composereditor.
  { category: "t3-fetch", pattern: /t3tools\.com\b/, reason: "T3's company site" },
  { category: "t3-fetch", pattern: /\.t3\.sh\b/, reason: "a host on T3's t3.sh domain" },
  { category: "connect", pattern: /clerk/i, reason: "Clerk sign-in, T3 Connect's accounts" },
  {
    category: "connect",
    pattern: /\b(?:app|clerk|relay|preview)\.t3\.codes\b/,
    reason: "a T3 Connect host",
  },
  { category: "connect", pattern: /RELAY_URL|cloud-relay-/, reason: "the relay's address" },
  {
    category: "connect",
    pattern: /t3-relay-/,
    reason: "relay-signed headers and relay client files",
  },
  {
    category: "connect",
    pattern: /[mM]anagedRelay|contracts\/relay\b|\bRelayApi\b/,
    reason: "T3's relay client",
  },
  {
    category: "connect",
    pattern: /cloudflared|cloudflare_tunnel/i,
    reason: "the managed tunnel runtime",
  },
  {
    category: "connect",
    pattern: /challenges\.cloudflare\.com/,
    reason: "Clerk's bot check (Cloudflare Turnstile)",
  },
  {
    category: "connect",
    pattern: /\/api\/(?:connect|t3-connect|guest)\b/,
    reason: "a Connect or guest-link route",
  },
  {
    category: "connect",
    pattern: /GuestShare|guestShare|guestStream|GuestPage/,
    reason: "guest links, which need T3 Connect's tunnel",
  },
  {
    category: "connect",
    pattern:
      /expo-notifications|get(?:Expo|Device)PushTokenAsync|firebase[-.]messaging|FirebaseMessaging|googleServicesFile|GOOGLE_SERVICES_FILE|pushToStartToken/,
    reason: "phone push through T3's relay",
  },
  { category: "connect", pattern: /T3[ -]?Connect(?!ion)/i, reason: "T3 Connect by name" },
  {
    category: "other-app-folders",
    pattern: /~\/\.t3\b(?!-)/,
    reason: "T3 Code's home folder, which Orbicient must never write to",
  },
  { category: "t3-name", pattern: /\bT3 Code\b/i, reason: "the product name T3 Code" },
  {
    category: "t3-name",
    pattern: /[tT]3[cC]ode|T3CODE(?!_)/,
    reason: "the t3code name (scheme, storage keys, lint prefix, IDs)",
  },
  { category: "t3-name", pattern: /T3CODE_/, reason: "a T3CODE_ environment variable" },
  { category: "t3-name", pattern: /t3tools/i, reason: "T3's package scope or company ID" },
  {
    category: "t3-name",
    pattern: /(?<![A-Za-z0-9])t3-code(?![A-Za-z0-9])/i,
    reason: "the t3-code MCP server or entrypoint name",
  },
  { category: "t3-name", pattern: /\bT3\b(?![ -]Code\b)/, reason: "T3 as a word" },
  {
    category: "t3-name",
    pattern: /(?<![A-Za-z0-9])t3_[a-z]/,
    reason: "a t3_ name (agent tools, cookie, metrics, native symbols)",
  },
  {
    category: "t3-name",
    pattern:
      /(?<![\w@./-])t3(?:\.cmd|\.exe|\.mjs)?(?:(?=["'`#])|(?= (?:serve|start|up|status|pair|auth|service|update|install|uninstall|doctor|policy|environment|app|thread|project|workflow|theme|trace|browser|checkpoint|help)\b)|(?= -{1,2}[a-z])|(?=@(?:nightly|preview|latest|\$|\d|["'`])))/,
    reason: "the t3 command or the bare name t3",
  },
  {
    category: "t3-name",
    pattern:
      /\b(?:the|[Ii]nstall(?:ed|ing)?|[Rr]emov(?:e|ed|ing)|[Uu]ninstall(?:ed|ing)?|[Uu]pdat(?:e|ed|ing)|[Rr]un|[Rr]estart|named|called) t3\b|\bt3 (?:command|binary|launcher|CLI|cli|from|is|isn't|was|v\d)/,
    reason: "the t3 command named in a sentence",
  },
  {
    category: "t3-name",
    pattern: /(?<![\w-])t3:(?=[a-z$])/,
    reason: "a t3: key, id or method name",
  },
  {
    category: "t3-name",
    pattern: /\bT3(?![Cc][Oo][Dd][Ee])(?=[A-Z_])/,
    reason: "T3 in a constant or type name",
  },
  {
    category: "t3-name",
    pattern: /[a-z]T3(?=[A-Z_]|\b)(?![Cc][Oo][Dd][Ee])/,
    reason: "T3 inside an identifier",
  },
  {
    category: "t3-name",
    pattern: /\bt3(?=[A-Za-z])(?![Cc]ode|tools)/,
    reason: "t3 at the start of a name",
  },
  {
    category: "t3-name",
    pattern: /\bt3-(?!code\b)[a-z]/,
    reason: "a t3- name (links, headers, folders, config keys)",
  },
  { category: "t3-name", pattern: /(?<![\w-])\.t3\b(?!\.)/, reason: "the .t3 folder name" },
  { category: "t3-name", pattern: /\bt3\.json\b/, reason: "the t3.json project file" },
  {
    category: "t3-name",
    pattern: /(?<![\w.-])t3\.[cm]?[jt]sx?\b/,
    reason: "a source file named t3",
  },
  { category: "t3-name", pattern: /\bt3\.(?:codes|tools|gg|chat|sh)\b/, reason: "a T3 domain" },
  {
    category: "t3-name",
    pattern: /(?<![\w.-])t3\/(?![\d/])/,
    reason: "a t3/ path, tag, ref or branch prefix",
  },
];

export const ALLOWED_HITS: ReadonlyArray<AllowedHit> = [
  {
    path: "packages/client-runtime/src/platform/storageDocument.ts",
    category: "connect",
    pattern: /"t3-connect"/,
    reason: "recognizes learned routes older builds saved, to drop them on load",
  },
  {
    path: "apps/desktop/src/settings/DesktopSavedEnvironments.ts",
    category: "connect",
    pattern: /Written by builds that had T3 Connect/,
    reason: "says why saved environments older builds wrote are skipped on read",
  },
  {
    path: "apps/server/src/policy/policyTemplates.ts",
    category: "connect",
    pattern: /Allow T3 Connect \(no effect\)|no longer includes T3 Connect/,
    reason: "the retired Connect policy toggle, kept inert so existing policies still load",
  },
  {
    path: "packages/contracts/src/auth.ts",
    category: "connect",
    pattern: /issued while T3 Connect existed/,
    reason: "says why the retired relay scopes still decode on stored credentials",
  },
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
    path: "packages/shared/src/dataFolder.ts",
    category: "other-app-folders",
    pattern: /distinct from T3 Code's ~\/\.t3/,
    reason: "names T3 Code's folder only to say Orbicient's data never shares it",
  },
  {
    path: "apps/server/scripts/migrate-dev-db.ts",
    category: "other-app-folders",
    pattern: /Refusing to rebuild a live database \(~\/\.orbicient, or T3 Code's ~\/\.t3\)/,
    reason: "the dev script's refusal to touch a live database, T3 Code's included",
  },
  {
    path: "apps/server/scripts/orbicient-sqlite-state.ts",
    category: "other-app-folders",
    pattern: /Refusing to mutate a live database \(~\/\.orbicient, or T3 Code's ~\/\.t3\)/,
    reason: "the dev script's refusal to touch a live database, T3 Code's included",
  },
  {
    path: "evals/mcp-tool-use/secret-grading.ts",
    category: "other-app-folders",
    pattern: /as in S=~\/\.t3\/userdata\/secrets\/files/,
    reason: "describes the secret paths the grader matches in transcripts captured under T3 Code",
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
    path: ".gitignore",
    category: "t3-name",
    pattern: /^\.t3$/,
    reason: "worktrees made before the rename still hold a .t3 dev folder",
  },
  ...[
    { path: "vite.config.ts", pattern: /^\s*"\*\*\/\.t3\/\*\*",$/ },
    { path: ".devcontainer/devcontainer.json", pattern: /^\s*"\*\*\/\.t3\/\*\*": true$/ },
  ].map((entry) => ({
    ...entry,
    category: "t3-name" as const,
    reason:
      "an old worktree's .t3 dev folder can hold whole checkouts; tests and editor watchers skip it",
  })),
  {
    path: "packages/shared/src/devHome.ts",
    category: "t3-name",
    pattern:
      /^\/\/ Worktrees made before the rename keep|^const LEGACY_WORKTREE_DEV_HOME = "\.t3";$/,
    reason: "a worktree's old .t3 dev folder still counts as a dev home, so cleanup spares it",
  },
  {
    path: "patches/@cursor__sdk@1.5.4.patch",
    category: "t3-name",
    pattern: /./,
    reason:
      "Cursor's own minified SDK code, whose identifiers include T3, quoted inside this patch",
  },
  {
    path: "patches/@ff-labs__fff-node@0.11.0.patch",
    category: "t3-name",
    pattern: /./,
    reason: "the fork's own patch notes, kept so the patch hash and its history stay unchanged",
  },
  {
    path: "patches/@legendapp__list@3.9.0.patch",
    category: "t3-name",
    pattern: /./,
    reason: "the fork's own patch notes, kept so the patch hash and its history stay unchanged",
  },
  {
    path: "patches/@cursor__sdk@1.5.4.patch",
    category: "telemetry",
    pattern: /./,
    reason:
      "Cursor's own SDK and its PostHog and Statsig code, quoted whole on each line of this patch to it",
  },
  {
    path: "scripts/lib/cli-external-packages.ts",
    category: "telemetry",
    pattern: /^\s*"@statsig\/(js-client|client-core)",$/,
    reason:
      "the Cursor SDK's own Statsig dependencies, kept outside the CLI bundle beside that SDK; Orbicient never calls them",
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
    pattern:
      /\{ relative: "\.(fx|codex|claude)\/skills", rank: [12] \}|^ \* fx's menu order: the workspace's `\.fx\/skills`/,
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
  // Sessions Orbicient launched (D10b, D38): read by that session's id, nothing else of Claude's.
  {
    path: "apps/server/src/orchestration-v2/workflowFileRead.ts",
    category: "other-app-folders",
    pattern: /NodePath\.join\(home, "\.claude"\), "projects"\);$/,
    reason:
      "D10b: workflow agent transcripts of a session Orbicient launched, bounded and contained",
  },
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts",
    category: "other-app-folders",
    pattern: /^\s*: yield\* resolveClaudeHomePath\(\{ homePath: "" \}\);$/,
    reason: "D38: the task list of a session Orbicient launched, read by its id",
  },
  // Claude's and Codex's home paths, handed to them or compared, never opened.
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts",
    category: "other-app-folders",
    pattern:
      /path\.resolve\(environment\.CLAUDE_CONFIG_DIR \?\? path\.join\(homeDirectory, "\.claude"\)\);$/,
    reason:
      "compares an instance's Claude home with the server's to pick how to fork; never opened",
  },
  {
    path: "apps/server/src/provider/Drivers/ClaudeHome.ts",
    category: "other-app-folders",
    pattern: /^\s*return path\.resolve\(path\.join\(home, "\.claude"\)\);$/,
    reason: "Claude Code's default home path, handed to Claude Code; never opened",
  },
  {
    path: "apps/server/src/provider/Drivers/ClaudeHome.ts",
    category: "other-app-folders",
    pattern: /^\s*const resolvedHomePath = yield\* resolveClaudeHomePath\(config\);$/,
    reason: "sets CLAUDE_CONFIG_DIR for the Claude process it launches",
  },
  {
    path: "apps/server/src/provider/Drivers/ClaudeHome.ts",
    category: "other-app-folders",
    pattern: /^\s*const resolvedHomePath = yield\* resolveClaudeHomePath\(config, environment\);$/,
    reason:
      "a continuation or cache key from the home path; only the folder's own real path is resolved",
  },
  {
    path: "apps/server/src/provider/Drivers/CodexHomeLayout.ts",
    category: "other-app-folders",
    pattern: /: path\.join\(home, "\.codex"\),$/,
    reason: "Codex's default home path, handed to Codex as CODEX_HOME; never opened",
  },
  // Text that names another app's folder or file without opening it.
  {
    path: "apps/server/scripts/record-pi-rpc-replay-fixture.ts",
    category: "other-app-folders",
    pattern: /workspace(?:'s `|, ")\.pi/,
    reason: "a throwaway workspace's own .pi folder in a fixture-recording script, not ~/.pi",
  },
  {
    path: "apps/server/src/textGeneration/ClaudeTextGeneration.ts",
    category: "other-app-folders",
    pattern: /^\s*\/\/ One fixed folder: Claude Code keeps a ~\/\.claude\/projects entry/,
    reason: "a comment explaining why investigations run from one fixed folder",
  },
  {
    path: "packages/client-runtime/src/providerSkills.ts",
    category: "other-app-folders",
    pattern: /normalizedPath\.includes\("\/\.codex\/plugins\/"\)/,
    reason: "classifies a skill path Codex itself reported; never opened",
  },
  {
    path: "packages/contracts/src/settings.ts",
    category: "other-app-folders",
    pattern: /placeholder: "~\/\.(codex|claude)"/,
    reason: "a settings field's placeholder text",
  },
  {
    path: "packages/provider-kiro/src/server/acpSupport.ts",
    category: "other-app-folders",
    pattern: /^ \* `~\/\.kiro\/agents`, and the workspace's `\.kiro\/agents`\)/,
    reason: "a comment describing the agents Kiro itself offers",
  },
  {
    path: "packages/provider-kiro/src/server/status.ts",
    category: "other-app-folders",
    pattern: /^ \* `\.kiro\/agents` are not offered\.$/,
    reason: "a comment describing Kiro's own agent list",
  },
  {
    path: "packages/provider-pi/src/server/driver.ts",
    category: "other-app-folders",
    pattern: /^\/\/ User-wide ~\/\.pi\/agent state makes continuation identity/,
    reason: "a comment",
  },
  {
    path: "packages/provider-pi/src/server/status.ts",
    category: "other-app-folders",
    pattern: /configure an API key in ~\/\.pi\/agent\."$/,
    reason: "a message telling the user where Pi keeps its keys",
  },
  {
    path: "apps/server/scripts/record-fx-acp-replay-fixture.ts",
    category: "other-app-folders",
    pattern: /~\/\.fx\/settings\.json; restore it after\.$|path\.join\(home, "\.fx", "skills"\)/,
    reason:
      "a maintainer's fixture-recording script, not shipped: lists fx skill names only to scrub them from the recording",
  },
  {
    path: "packages/provider-fx/src/server/acpSupport.ts",
    category: "other-app-folders",
    pattern: /^\s*\/\*\* fx inherits the user's `~\/\.fx\/mcp\.json` servers/,
    reason: "a comment describing what fx itself reads",
  },
  {
    path: "packages/provider-fx/src/server/status.ts",
    category: "other-app-folders",
    pattern: /^\s*\/\/ Every `fx acp` session is saved under `~\/\.fx`/,
    reason: "a comment explaining why fx runs no text generation",
  },
  {
    path: "scripts/mobile-behavior/environment.ts",
    category: "other-app-folders",
    pattern: /NodePath\.join\(workspace, "\.fx\/skills\/eval-notes"\)/,
    reason: "a throwaway workspace's own skill folder",
  },
  {
    path: "packages/provider-opencode/src/server/OpenCodeRuntime.ts",
    category: "other-app-secrets",
    pattern: /^\s*\/\/ Shared opencode\.db locks are transient/,
    reason: "a comment about OpenCode's own lock errors",
  },
  {
    path: "apps/mobile/src/features/showcase/showcaseEnvironmentRows.ts",
    category: "t3-fetch",
    pattern: /"https:\/\/suspense-vps\.hel1\.t3\.sh\/",$/,
    reason:
      "a made-up environment address shown only in screenshot builds (EXPO_PUBLIC_SHOWCASE=1); nothing connects to it",
  },
  ...[
    "apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditor.podspec",
    "apps/mobile/modules/t3-highlights/T3HighlightsNative.podspec",
    "apps/mobile/modules/t3-native-controls/ios/T3NativeControls.podspec",
    "apps/mobile/modules/t3-preview-tunnel/ios/T3PreviewTunnel.podspec",
    "apps/mobile/modules/t3-review-diff/T3ReviewDiffNative.podspec",
    "apps/mobile/modules/t3-source-text/T3SourceText.podspec",
    "apps/mobile/modules/t3-terminal/T3TerminalNative.podspec",
    "apps/mobile/modules/t3-voice-transcription/ios/T3VoiceTranscription.podspec",
    "apps/mobile/modules/t3-web-socket/ios/T3WebSocket.podspec",
  ].map((path) => ({
    path,
    category: "t3-fetch" as const,
    pattern: /^\s*s\.(homepage|author)\s*= /,
    reason: "the homepage and author fields of a local CocoaPods spec; nothing fetches them",
  })),
  // The phone cannot be built here, so its native modules keep their folder, module, package and
  // generated names until the first phone build can prove a rename (D82).
  ...[
    "t3-composer-editor",
    "t3-highlights",
    "t3-native-controls",
    "t3-preview-tunnel",
    "t3-review-diff",
    "t3-source-text",
    "t3-subscription-widget",
    "t3-terminal",
    "t3-voice-transcription",
    "t3-web-socket",
    "t3-widget-expiry",
  ].map((folder) => ({
    path: `apps/mobile/modules/${folder}/`,
    category: "t3-name" as const,
    pattern: /t3/i,
    reason: "renamed at the first phone build (F11)",
  })),
  // The app and its config reach those modules by the same unchanged module names and folders.
  ...[
    "apps/mobile/src/",
    "apps/mobile/.swiftlint.yml",
    "apps/mobile/package.json",
    "apps/mobile/scripts/generate-highlights.mts",
    "knip.jsonc",
    "scripts/release-smoke.ts",
    "third-party-licenses.config.json",
    "vite.config.ts",
  ].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern:
      /modules\/t3-[a-z-]+|\bT3(?:NativeControls|SecretInput|PreviewTunnel|ReviewDiffSurface|ReviewDiffView|WorkspaceNavigation|TerminalSurface|VoiceTranscription|ComposerEditor|Highlights|FoldPosture|KeyboardCommands|WebSocket|WidgetExpiry)(?![A-Za-z])/,
    reason: "a phone native module's own name or folder, renamed at the first phone build (F11)",
  })),
  {
    path: "apps/mobile/src/features/pull-requests/botBadgeImages.ts",
    category: "telemetry",
    pattern: /^\s*"api\.segment\.io\/v1\/pixel\/",$/,
    reason:
      "a prefix in the list of bot badge images the pull request view hides; matching it loads nothing",
  },
  ...["apps/server/schema/expo.graphql", "packages/issue-tracker-linear/schema/linear.graphql"].map(
    (path) => ({
      path,
      category: "telemetry" as const,
      pattern: /posthog/i,
      reason:
        "Expo's or Linear's published GraphQL schema, read only to generate typed queries; no query reads or sets its PostHog fields",
    }),
  ),
  // The web client's spans travel to its own server in OTLP's JSON shape and land in the local
  // trace file; nothing is exported off the machine.
  {
    path: "apps/web/src/observability/clientTracing.ts",
    category: "telemetry",
    pattern:
      /import \{ OtlpExporter, OtlpSerialization, OtlpTracer \} from "effect\/observability";|^\s*OtlpTracer\.make\(\{$/,
    reason:
      "posts the web client's spans to its own server's local trace route, never off the machine",
  },
  {
    path: "apps/server/src/http.ts",
    category: "telemetry",
    pattern:
      /import \{ OtlpTracer \} from "effect\/observability";|cast<unknown, OtlpTracer\.TraceData>/,
    reason: "decodes the web client's spans into the local trace file",
  },
  {
    path: "packages/shared/src/observability.ts",
    category: "telemetry",
    pattern:
      /import \{ OtlpResource, OtlpTracer \} from "effect\/observability";|OtlpTracer\.(ScopeSpan|TraceData)/,
    reason: "types for decoding the web client's spans into the local trace file",
  },
  ...[
    "packages/contracts/src/settings.ts",
    "apps/web/src/components/settings/ProviderSettingsForm.tsx",
  ].map((path) => ({
    path,
    category: "other-app-secrets" as const,
    pattern: /Keeps \.claude\.json and \.claude separate\./,
    reason: "a settings field's description of what a Claude home holds",
  })),
  ...["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"].map((locale) => ({
    path: `apps/web/src/i18n/translations/${locale}.json`,
    category: "other-app-secrets" as const,
    pattern: /^\s*"64c54bc5fecc68d1": /,
    reason: "the translated description of what a Claude home holds",
  })),
  // D81: ref names are rebuilt from this prefix, so a new one would cut old threads off.
  ...[
    "apps/server/src/orchestration-v2/CheckpointService.ts",
    "apps/server/integration/TransferBudgetV2Fixture.integration.ts",
  ].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /refs\/t3\/orchestration-v2\/checkpoints/,
    reason: "the checkpoint ref prefix, kept so old threads still find their checkpoints (D81)",
  })),
  {
    path: "apps/server/src/storageCleanup.ts",
    category: "t3-name",
    pattern: /refs\/t3\//,
    reason: "ref prefixes older builds wrote in users' repos, still pruned and still skipped",
  },
];

const SKIPPED_FOLDERS = [".repos/"];

const CHECK_FILE = "scripts/forbidden-patterns-check.ts";

// Skills in skills/ ship to agents with the app, so they are read like code.
const isProse = (path: string): boolean =>
  !path.startsWith("skills/") &&
  (path.startsWith("docs/") || path.endsWith(".md") || path.endsWith(".mdx"));

/** Whether a repo-relative path is shipped code or config this check reads. */
export function isScannedPath(path: string): boolean {
  return isReadPath(path) && !isProse(path);
}

/** Whether a repo-relative path is prose (docs, Markdown) read only for prose categories. */
export function isProsePath(path: string): boolean {
  return isReadPath(path) && isProse(path);
}

/** Whether a path's own name is checked: every file outside vendored and skipped folders. */
export function isNamedPath(path: string): boolean {
  if (path === CHECK_FILE) return false;
  for (const folder of SKIPPED_FOLDERS) {
    if (path.startsWith(folder)) return false;
  }
  return !path.includes("node_modules/");
}

function isReadPath(path: string): boolean {
  if (!isNamedPath(path)) return false;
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
  if (fileName === "pnpm-lock.yaml") return false;
  return true;
}

// `search` keeps no state between calls, unlike `test` on a pattern with the g flag.
const matches = (pattern: RegExp, text: string): boolean => text.search(pattern) !== -1;

/**
 * Finds every line that matches a forbidden rule and is not allowed, plus allowances nothing used.
 * Prose files are checked only for `proseCategories`; `pathCategories` also check each file's path,
 * reported as line 0. A `pathOnly` file (binary, or a test) has only its path checked.
 */
export function findForbiddenHits(input: {
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly text: string;
    readonly prose?: boolean;
    readonly pathOnly?: boolean;
  }>;
  readonly rules: ReadonlyArray<ForbiddenRule>;
  readonly allowed: ReadonlyArray<AllowedHit>;
  readonly proseCategories?: ReadonlySet<ForbiddenCategory>;
  readonly pathCategories?: ReadonlySet<ForbiddenCategory>;
}): { hits: Array<ForbiddenHit>; unusedAllowances: Array<AllowedHit> } {
  const hits: Array<ForbiddenHit> = [];
  const usedAllowances = new Set<AllowedHit>();

  for (const file of input.files) {
    const rules =
      file.prose === true
        ? input.rules.filter((rule) => input.proseCategories?.has(rule.category) === true)
        : input.rules;
    const pathRules = rules.filter((rule) => input.pathCategories?.has(rule.category) === true);
    const lines = file.pathOnly === true ? [file.path] : [file.path, ...file.text.split("\n")];

    for (let index = 0; index < lines.length; index++) {
      const lineText = lines[index] ?? "";

      for (const rule of index === 0 ? pathRules : rules) {
        if (!matches(rule.pattern, lineText)) continue;

        const allowance = input.allowed.find(
          (entry) =>
            (entry.path.endsWith("/")
              ? file.path.startsWith(entry.path)
              : entry.path === file.path) &&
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
          line: index,
          text: lineText.trim().slice(0, 160),
          reason: rule.reason,
        });
      }
    }
  }

  const unusedAllowances = input.allowed.filter((entry) => !usedAllowances.has(entry));
  return { hits, unusedAllowances };
}

/** Whether the check fails: any unused allowance, or any hit outside the report-only categories. */
export function checkFails(input: {
  readonly hits: ReadonlyArray<ForbiddenHit>;
  readonly unusedAllowances: ReadonlyArray<AllowedHit>;
  readonly reportOnly: ReadonlySet<ForbiddenCategory>;
}): boolean {
  return (
    input.unusedAllowances.length > 0 ||
    input.hits.some((hit) => !input.reportOnly.has(hit.category))
  );
}

const folderOf = (path: string): string => {
  const parts = path.split("/");
  if (parts.length === 1) return "(root)";
  return parts[0] === "apps" || parts[0] === "packages" ? `${parts[0]}/${parts[1]}` : parts[0]!;
};

/**
 * The check's printed report and whether it fails. Report-only categories come first, as counts
 * per folder naming its three largest files, so the hits that fail the check stay at the end.
 */
export function formatCheckReport(input: {
  readonly hits: ReadonlyArray<ForbiddenHit>;
  readonly unusedAllowances: ReadonlyArray<AllowedHit>;
  readonly reportOnly: ReadonlySet<ForbiddenCategory>;
  readonly filesScanned: number;
}): { readonly lines: ReadonlyArray<string>; readonly fails: boolean } {
  const lines: Array<string> = [];
  const categories = Object.keys(CATEGORY_TITLES) as Array<ForbiddenCategory>;
  const hitsIn = (category: ForbiddenCategory) =>
    input.hits.filter((hit) => hit.category === category);

  for (const category of categories.filter((name) => input.reportOnly.has(name))) {
    const categoryHits = hitsIn(category);
    lines.push(
      `\n${category} (${categoryHits.length}) (report only) — ${CATEGORY_TITLES[category]}`,
    );
    const perFolder = new Map<string, Map<string, number>>();
    for (const hit of categoryHits) {
      const perFile = perFolder.get(folderOf(hit.path)) ?? new Map<string, number>();
      perFile.set(hit.path, (perFile.get(hit.path) ?? 0) + 1);
      perFolder.set(folderOf(hit.path), perFile);
    }
    for (const folder of [...perFolder.keys()].sort()) {
      const perFile = perFolder.get(folder)!;
      const total = [...perFile.values()].reduce((sum, count) => sum + count, 0);
      const largest = [...perFile.entries()]
        .sort(([pathA, a], [pathB, b]) => b - a || pathA.localeCompare(pathB))
        .slice(0, 3)
        .map(([path, count]) => `${path} ${count}`)
        .join(", ");
      lines.push(`  ${folder}  ${total} hits — ${largest}`);
    }
  }
  for (const category of categories.filter((name) => !input.reportOnly.has(name))) {
    const categoryHits = hitsIn(category);
    lines.push(`\n${category} (${categoryHits.length}) — ${CATEGORY_TITLES[category]}`);
    for (const hit of categoryHits) {
      lines.push(`  ${hit.path}:${hit.line}  [${hit.reason}]  ${hit.text}`);
    }
  }

  const failing = input.hits.filter((hit) => !input.reportOnly.has(hit.category));
  const failingFiles = new Set(failing.map((hit) => hit.path)).size;
  lines.push(
    `\n${failing.length} forbidden hits in ${failingFiles} files (${input.filesScanned} files scanned).`,
  );
  const reportOnly = input.hits.filter((hit) => input.reportOnly.has(hit.category));
  if (reportOnly.length > 0) {
    const reportOnlyFiles = new Set(reportOnly.map((hit) => hit.path)).size;
    const names = [...new Set(reportOnly.map((hit) => hit.category))].join(", ");
    lines.push(
      `${reportOnly.length} report-only hits in ${reportOnlyFiles} files (${names}), not failing yet.`,
    );
  }
  for (const entry of input.unusedAllowances) {
    lines.push(
      `Unused allowance (delete it): ${entry.path} ${entry.category} ${entry.pattern} — ${entry.reason}`,
    );
  }
  return { lines, fails: checkFails(input) };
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

  const files: Array<{ path: string; text: string; prose: boolean; pathOnly: boolean }> = [];
  for (const relativePath of listing.paths.filter(isNamedPath)) {
    const pathOnly = { path: relativePath, text: "", prose: false, pathOnly: true };
    if (!isScannedPath(relativePath) && !isProsePath(relativePath)) {
      files.push(pathOnly);
      continue;
    }
    const read = yield* fs.readFileString(path.join(repoRoot, relativePath)).pipe(Effect.option);
    // Deleted files and folders cannot be read; they hold nothing to check.
    if (read._tag === "None") continue;
    // Binary files (images, fonts) hold NUL bytes; they cannot contain these patterns.
    if (read.value.includes("\u0000")) {
      files.push(pathOnly);
      continue;
    }
    files.push({
      path: relativePath,
      text: read.value,
      prose: isProsePath(relativePath),
      pathOnly: false,
    });
  }
  const filesRead = files.filter((file) => !file.pathOnly).length;
  if (filesRead === 0) {
    yield* Console.error("No files were scanned; nothing was checked.");
    yield* Effect.sync(() => (process.exitCode = 1));
    return;
  }

  const { hits, unusedAllowances } = findForbiddenHits({
    files,
    rules: FORBIDDEN_RULES,
    allowed: ALLOWED_HITS,
    proseCategories: PROSE_CATEGORIES,
    pathCategories: PATH_CATEGORIES,
  });

  const report = formatCheckReport({
    hits,
    unusedAllowances,
    reportOnly: REPORT_ONLY_CATEGORIES,
    filesScanned: filesRead,
  });
  for (const line of report.lines) yield* Console.log(line);
  if (report.fails) {
    yield* Effect.sync(() => (process.exitCode = 1));
  }
});

const command = Command.make("forbidden-patterns-check", {}, () => runCheck()).pipe(
  Command.withDescription(
    "List code that reads other apps' secrets or folders, calls private provider endpoints, sends telemetry, fetches from T3, uses T3 Connect, or is named after T3; fail while any remain outside report-only categories.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
