#!/usr/bin/env node
// Fails while the code holds what Orbicient Code must never ship: other apps' secrets or folders,
// private endpoints, telemetry, T3 fetches, T3 Connect, T3's name where the user sees it,
// unapproved outside addresses, denied or new libraries, and native-library loaders.
// T3's internal names are expected and allowed.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { TOP_LEVEL_DOMAINS } from "./lib/top-level-domains.ts";

export type ForbiddenCategory =
  | "other-app-secrets"
  | "private-endpoints"
  | "other-app-folders"
  | "telemetry"
  | "t3-fetch"
  | "connect"
  | "t3-name"
  | "t3-identity"
  | "new-address"
  | "dependency"
  | "native-loader";

export interface ForbiddenRule {
  readonly category: ForbiddenCategory;
  readonly pattern: RegExp;
  readonly reason: string;
  /** A T3-name rule that also reads internal files, because what it matches is shown to the user. */
  readonly everywhere?: boolean;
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
  "t3-name": "Names Orbicient after T3 where the user sees it",
  "t3-identity": "Shares T3 Code's machine identity, so it would collide with an installed T3 Code",
  "new-address": "Reaches an outside address that is not on orbicient/allowed-addresses.json",
  dependency: "Depends on a denied library, or on one added since the comparison commit",
  "native-loader": "Loads a native library",
};

/** Categories whose rules also run on each scanned file's own path. */
export const PATH_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set(["t3-name"]);

/** Categories that read only what the user sees; T3's internal names stay T3's. */
const VISIBLE_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set(["t3-name"]);

/** Categories that read only code that ships in an app, not tooling, config or docs. */
const SHIPPED_CATEGORIES: ReadonlySet<ForbiddenCategory> = new Set([
  "native-loader",
  "t3-identity",
]);

const VISIBLE_FILE = /\.(?:mdx?|png|ico|icns|svg|webp|jpe?g|gif)$/;

/** Docs, translation catalogs (which hold the interface copy) and icons. */
export function isVisibleSurface(path: string): boolean {
  return path.includes("/i18n/translations/") || VISIBLE_FILE.test(path);
}

export const FORBIDDEN_RULES: ReadonlyArray<ForbiddenRule> = [
  {
    category: "t3-identity",
    pattern:
      /(?<![A-Za-z0-9_])(?:T3CODE_HOME|T3CODE_PORT|T3CODE_HOST|T3CODE_INSTALL_BIN_DIR|T3_SERVICE_LAUNCHER_CONTEXT|T3_BOOT_SERVICE_UNIT)(?![A-Za-z0-9_])/,
    reason:
      "a variable that chooses T3 Code's home, port, command folder or service, which a T3 Code shell passes on",
  },
  {
    category: "t3-identity",
    pattern: /(?<![\w.\\-])\.t3(?=["'`/\\]|$)/,
    reason: "T3 Code's data folder ~/.t3",
  },
  {
    category: "t3-identity",
    pattern: /com\.t3tools\.(?:t3code|T3Code)/,
    reason: "T3 Code's bundle id",
  },
  {
    category: "t3-identity",
    pattern:
      /\bt3code(?:-dev|-preview)?:\/\/|(?:SCHEMES?|[Ss]chemes?)\b[^\n]*["'`]t3code(?:-dev|-preview)?["'`]/,
    reason: "T3 Code's link scheme",
  },
  {
    category: "t3-identity",
    pattern: /["'`](?:T3 Code \((?:Alpha|Beta|Nightly|Dev)\)|t3code-(?:dev|v2))["'`]/,
    reason: "T3 Code's app or profile folder name",
  },
  {
    category: "t3-identity",
    pattern: /[\w.+-]@(?:[\w-]+\.)*(?:t3\.(?:codes|gg|chat|sh|tools)|t3tools\.com)\b/i,
    reason: "an email address on a T3 domain, so the app would speak or commit as T3",
  },
  {
    category: "t3-identity",
    pattern:
      /\bcommand -v t3\b|\bwhich(?: -a)? t3\b|["'`]t3 v|\\x1b\[[\d;]*mt3\\x1b|Command\.make\(["'`]t3["'`]|(?<![\w.-])t3\.cmd\b|(?:join|resolve)\([^\n]*["'`]t3["'`]\)|basename\([^\n]*===\s*["'`]t3(?:\.cmd)?["'`]|["'`]t3(?:\.cmd)?["'`] : ["'`]t3["'`]|^\s*["'`]t3["'`],?\s*$/,
    reason:
      "T3 Code's command name t3, looked up, written, removed or printed as a version, so it finds or claims an installed T3 Code",
  },
  {
    category: "t3-identity",
    pattern:
      /(?<![\w@./-])t3@(?=[\d$<{]|(?:latest|nightly|preview)\b)|\b(?:npx|bunx|dlx|npm (?:install|i|add|exec)|pnpm add|bun add|yarn (?:global )?add)(?: +-{1,2}[\w-]+)* +t3(?![\w./@-])/,
    reason:
      "T3's npm package t3, run, installed or named as t3@<version>, which installs T3 Code itself",
  },
  {
    category: "t3-identity",
    pattern:
      /branchNamePrefix\b[^\n]*["'`]t3["'`]|BRANCH_PREFIX\s*=\s*["'`]t3(?:code)?\b|`t3code[/-]pr-\$\{/,
    reason: "a branch name Orbicient makes that starts with T3's t3 or t3code prefix",
  },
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
    pattern:
      /["'`]\.(?:config|cache)["'`]\)?\s*,\s*["'`](?!orbicient\b)[\w.-]+["'`]|["'`]\.local["'`]\s*,\s*["'`](?:share|state)["'`]\s*,\s*["'`](?!orbicient\b)[\w.-]+["'`]|\.local\/(?:state|share)["'`]\)?\s*,\s*["'`](?!orbicient\b)[\w.-]+["'`]|["'`]Application Support["'`]\s*,\s*["'`](?!Orbicient\b)[\w .-]+["'`]|(?:[hH]ome\w*|homedir\(\)|HomeDirectory)\)?\s*,\s*["'`]\.(?!orbicient\b|local\b|config\b|cache\b)[\w-]+["'`]/,
    reason:
      "another app's config, state, data or Application Support folder, or a dot-folder in the home folder, built from path pieces",
  },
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
  {
    category: "t3-name",
    pattern: /\bT3 Code\b/i,
    reason: "the product name T3 Code, in copy, app and window names, or text agents repeat",
    everywhere: true,
  },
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
    pattern:
      /^(?!\s*(?:\/\/|\/\*|\*|#))(?:.*?["'`>][^"'`<>]*?|.*?\b(?!(?:interface|class|type|namespace|enum|const|let|var|function|new|extends|implements) )[a-z]+[,.;:]? )\bT3\b(?![ -]Code\b)(?!-[A-Za-z])(?! (?:Connect|Tools)\b)/,
    reason: "T3 as the app's name in a string or interface text, which users and agents read",
    everywhere: true,
  },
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
    pattern:
      /\b(?:author|homepage|copyright|vendor|maintainer)\b["'`]?\s*:[^\n]*(?:T3 Tools|t3\.codes|t3tools\.com)/i,
    reason:
      "T3's company or site in the app's build metadata, which the About panel and installers show",
    everywhere: true,
  },
  {
    category: "t3-name",
    pattern: /\\x1b\[[\d;]*m\s*t3(?:code)?\b(?![:/_-])|[→❯] t3code\b(?![:/_-])/,
    reason: "T3's name printed to a terminal, next to escape codes or a prompt",
    everywhere: true,
  },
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
  { category: "native-loader", pattern: /\bkoffi\b/, reason: "koffi, a foreign-function loader" },
  {
    category: "native-loader",
    pattern: /\b(?:ffi-napi|ffi-rs|node-ffi|ref-napi)\b|bun:ffi|\bDeno\.dlopen\b/,
    reason: "a foreign-function library",
  },
  {
    category: "native-loader",
    pattern: /process\.dlopen|(?<![\w.])dlopen\(/,
    reason: "loads a native library by path",
  },
  {
    category: "native-loader",
    pattern: /System\.load(?:Library)?\(|\bLoadLibrary(?:Ex)?[AW]?\(/,
    reason: "loads a native library on Android, the JVM or Windows",
  },
  {
    category: "native-loader",
    pattern: /require\(\s*["'`][^"'`]+\.node["'`]\s*\)/,
    reason: "requires a compiled Node addon",
  },
];

export const ALLOWED_HITS: ReadonlyArray<AllowedHit> = [
  {
    path: "apps/server/src/cloud/pinnedRuntime.ts",
    category: "t3-identity",
    pattern: /^\s*entryPath: path\.join\(versionDir, platform === "win32" \? "t3\.exe" : "t3"\),$/,
    reason:
      "the runtime's own executable inside its version folder, named by the build; the command on PATH is orbicient",
  },
  {
    path: "packages/ssh/src/launcherTestHarness.ts",
    category: "t3-identity",
    pattern: /^\s*NodePath\.join\(version, "t3"\),$/,
    reason: "test harness: the runtime's own executable inside a version folder, not the command",
  },
  {
    path: "oxlint-plugin-t3code/rules/no-untranslated-copy.ts",
    category: "t3-name",
    pattern: /^\s*"T3 Chat",$/,
    reason: "a lint rule's list of product names that need no translation; nobody sees it",
  },
  {
    path: "apps/desktop/src/ipc/methods/window.ts",
    category: "other-app-folders",
    pattern:
      /^\s*const extensionsDir = path\.join\(yield\* HostProcess\.HomeDirectory, "\.vscode", "extensions"\);$/,
    reason:
      "only where the theme file picker opens; nothing there is read unless the owner picks a file",
  },
  {
    path: "apps/server/src/provider/Drivers/CodexHomeLayout.ts",
    category: "other-app-folders",
    pattern:
      /^\s*const source = path\.join\(homePath, "\.tmp", "bundled-marketplaces", BUNDLED_MARKETPLACE\);$/,
    reason:
      "a path inside the Codex home Orbicient made for the thread, handed to Codex as a setting; Orbicient reads nothing there",
  },
  {
    path: "evals/mcp-tool-use/pull-request-machine.ts",
    category: "other-app-folders",
    pattern:
      /^const CLAUDE_RESULTS = `\$\{HOME\}\/\.claude\/projects\/-home-user-app\/tool-results`;$/,
    reason: "a path on the eval's pretend machine, made in a temporary folder",
  },
  {
    path: "packages/shared/src/changedFileKind.ts",
    category: "other-app-folders",
    pattern:
      /^\s*\/\/ Test folders in Ruby and JS projects, but `\.kiro\/specs\/login\/requirements\.md` is/,
    reason: "an example path in a comment",
  },
  {
    path: "packages/provider-copilot/src/server/auth.ts",
    category: "other-app-folders",
    pattern:
      /Remove it from config\.json in Copilot's folder \(\$\{options\.environment\.COPILOT_HOME \|\| "~\/\.copilot"\}\)/,
    reason: "tells the owner which file to edit; Orbicient never opens it",
  },
  {
    path: "docs/user/providers-copilot.md",
    category: "other-app-folders",
    pattern: /^- \*\*No system keychain\*\*: Copilot keeps your login/,
    reason: "tells the owner where Copilot saves its own login; Orbicient never opens it",
  },
  {
    path: "apps/server/src/serverOwnership.ts",
    category: "other-app-folders",
    pattern: /NodePath\.join\(homeDir, "\.config", "systemd", "user", BOOT_SERVICE_UNIT_FILE\)/,
    reason: "Orbicient's own background service unit, in systemd's user unit folder",
  },
  {
    path: "apps/server/src/vcs/checkpointCaptureIndex.ts",
    category: "other-app-folders",
    pattern: /path\.join\(home, "\.config", "git", "attributes"\)/,
    reason:
      "git's global attributes file, read so checkpoints treat files as the owner's git does; git is the tool Orbicient drives",
  },
  {
    path: "packages/provider-cursor/src/server/skills.ts",
    category: "other-app-folders",
    pattern:
      /\{ directory: path\.join\(userHome, "\.agents", "skills"\), scope: "user" as const \}/,
    reason:
      "the shared ~/.agents/skills folder agents read by convention, not one app's home (patch 0306)",
  },
  {
    path: "packages/ssh/src/config.ts",
    category: "other-app-folders",
    pattern: /path\.join\(homeDir, "\.ssh"\)/,
    reason: "the SSH client's config, read to list the owner's SSH hosts for remote connections",
  },
  {
    path: "apps/desktop/src/snapShot/CaptureShortcutConfig.ts",
    category: "other-app-folders",
    pattern:
      /NodePath\.join\(env\.XDG_CONFIG_HOME \|\| NodePath\.join\(home, "\.config"\), "niri", "config\.kdl"\)/,
    reason:
      "Linux only: the niri window manager's keyboard shortcut file, where the capture shortcut is set up",
  },
  {
    path: "scripts/metrics/web/client-metrics.ts",
    category: "other-app-folders",
    pattern: /path\.join\(home, "\.cache", "t3-client-metrics"\)/,
    reason: "a maintainer benchmark script's own cache folder; it never ships",
  },
  {
    path: "scripts/orbicient/sync.ts",
    category: "other-app-folders",
    pattern: /^\s*"Read\(~\/\.(?:t3|claude|codex)\/\*\*\)",$/,
    reason: "deny rules that keep the sync's repair agent out of these folders",
  },
  {
    path: "scripts/orbicient/repair-prompt.md",
    category: "other-app-folders",
    pattern: /`~\/\.t3`/,
    reason: "the repair agent's fixed prompt tells it never to read or touch T3 Code's folder",
  },
  {
    path: "scripts/orbicient/repair-prompt.md",
    category: "t3-fetch",
    pattern: /^- T3 upstream: remote `upstream` = /,
    reason:
      "the repair agent's prompt quotes the plan's Global Constraints, which name T3's remote",
  },
  {
    path: "scripts/orbicient/repair-prompt.md",
    category: "connect",
    pattern: /^ {2}- no T3 Connect, relay, Clerk, guest links or push through T3;$/,
    reason: "the repair agent's prompt quotes the constraint that keeps T3 Connect out",
  },
  {
    path: "scripts/orbicient/repair-prompt.md",
    category: "t3-name",
    pattern: /T3|t3/,
    reason:
      "the repair agent's prompt explains the layer over T3 Code and quotes the plan's Global Constraints; agents read it, users never see it",
  },
  {
    path: "docs/operations/upstream-sync.md",
    category: "t3-name",
    pattern: /\bT3\b|T3 Code|T3CODE_|t3-/,
    reason: "the maintainer runbook for syncing Orbicient with T3, which has to name it",
  },
  {
    path: "pnpm-workspace.yaml",
    category: "connect",
    pattern: /^\s*(?:- )?"@clerk\/[\w.-]+(?:>[\w@/.-]+)?(?:@[\w.-]+)?":?(?: |$)/,
    reason: "inert version pin: no package depends on it; removing it forces a full re-resolve",
  },
  {
    path: "apps/server/src/persistence/orbicientDataSteps.ts",
    category: "t3-name",
    pattern: /'T3 Code (?:Web|Desktop|Mobile)'/,
    reason:
      "the data step renames session labels clients stored under T3 Code's name, so it must name them",
  },
  {
    path: "apps/server/src/orbicientDataFolder.ts",
    category: "t3-name",
    pattern: /T3 Code's/,
    reason: "the refusal of T3 Code's data folder names the app whose folder it refuses",
  },
  {
    path: "apps/server/src/orbicientDataFolder.ts",
    category: "t3-identity",
    pattern: /^const T3_CODE_DATA_FOLDER_NAME = "\.t3";$/,
    reason: "the folder the server refuses to open, so it never shares T3 Code's database",
  },
  {
    path: "scripts/orbicient/layerFixture.ts",
    category: "t3-name",
    pattern: /T3 Code/,
    reason: "test fixture: a tiny upstream tree whose T3 Code text the branding step swaps",
  },
  // Guest links are gone (patch 0102): no RPC, route or screen creates a share. The share stays in
  // the event-sourced thread model so stored thread events and projections still decode.
  ...[
    "packages/contracts/src/baseSchemas.ts",
    "packages/contracts/src/composerContext.ts",
    "packages/contracts/src/guestShare.ts",
    "packages/contracts/package.json",
    "packages/contracts/src/milestones.ts",
    "packages/contracts/src/orchestrationV2.ts",
    "packages/provider-core/src/server/subagentProjection.ts",
    "apps/server/src/milestones/OrchestrationMilestones.ts",
    "apps/server/src/orchestration-v2/",
    "apps/server/src/persistence/Migrations.ts",
    "apps/server/src/persistence/Migrations/152_GuestShareLookupIndex.ts",
    "apps/server/src/testUtils/shardWeights.json",
  ].map((path) => ({
    path,
    category: "connect" as const,
    pattern: /GuestShare|guestShare|guestPending|guestMilestones|guestShare\.ts/,
    reason:
      "the inert guest-share part of the event-sourced thread model, kept so stored events still decode; nothing creates a share",
  })),
  // Saved connection profiles may say they were paired over T3 Connect. They still decode and
  // are routed as before, but no relay client, discovery or sign-in exists to reach them (0104).
  ...[
    "packages/client-runtime/src/connection/catalog.ts",
    "packages/client-runtime/src/connection/onboarding.ts",
    "packages/client-runtime/src/connection/resolver.ts",
    "packages/client-runtime/src/connection/routes.ts",
  ].map((path) => ({
    path,
    category: "connect" as const,
    pattern: /"t3-connect"/,
    reason: "the inert T3 Connect marker on saved connection profiles, kept so they still decode",
  })),
  // Where the vendored dependency tarballs in the tree were built from; nothing downloads them.
  ...["apps/mobile/deps/README.md", "apps/web/deps/README.md"].map((path) => ({
    path,
    category: "t3-fetch" as const,
    pattern: /github\.com\/pingdotgg\/(?:react-native-screens|enriched-markdown|pierre)\b/,
    reason: "names the fork a vendored tarball in the tree was built from; nothing fetches it",
  })),
  ...["evals/mcp-tool-use/README.md", "evals/pr-content/run.ts"].map((path) => ({
    path,
    category: "t3-fetch" as const,
    pattern: /pingdotgg\/t3code(?:#\d+|\/(?:issues|pull)\/\d+)/,
    reason: "cites the upstream issue an eval case reproduces; nothing fetches it",
  })),
  {
    path: "packages/client-runtime/src/connection/supervisor.ts",
    category: "connect",
    pattern: /logManagedRelayAccountChange/,
    reason:
      "the inert relay-lease branch of the connection supervisor; no relay lease can exist (0104)",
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
    path: "patches/@cursor__sdk@1.7.0.patch",
    category: "other-app-folders",
    pattern: /./,
    reason: "Cursor's own SDK code, quoted whole on each line of this patch to it",
  },
  {
    path: "patches/@cursor__sdk@1.7.0.patch",
    category: "private-endpoints",
    pattern: /./,
    reason: "Cursor's own SDK talking to Cursor's servers, quoted inside this patch to it",
  },
  {
    path: "patches/@cursor__sdk@1.7.0.patch",
    category: "other-app-secrets",
    pattern: /./,
    reason: "Cursor's own SDK reading its own saved login, quoted inside this patch to it",
  },
  {
    path: "patches/@cursor__sdk@1.7.0.patch",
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
    pattern:
      /"usage-home", "\.gemini", "antigravity-cli"|path\.join\(usageHome, "\.gemini", "antigravity-cli"\)/,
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
    pattern: /reads its sign-in under `\$HOME\/\.gemini`, so `home` points it/,
    reason: "a comment explaining why `agy usage` runs with a private home",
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
      "D10b: workflow agent transcripts of a session Orbicient launched, bounded and contained; joins the Claude transcript lookups, owner-approved 2026-12-19: read-only lookup of the session's own transcript",
  },
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
    category: "other-app-folders",
    pattern: /^\s*: yield\* resolveClaudeHomePath\(\{ homePath: "" \}\);$/,
    reason: "D38: the task list of a session Orbicient launched, read by its id",
  },
  // Claude's and Codex's home paths, handed to them or compared, never opened.
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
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
    pattern: /: path\.join\(home, "\.codex"\);$/,
    reason: "Codex's default home path, handed to Codex as CODEX_HOME; never opened",
  },
  // Task 5c: forms like the ones above, in files T3 added or renamed since the first fork.
  {
    path: "apps/server/src/provider/Drivers/ClaudeDriver.ts",
    category: "other-app-folders",
    pattern: /^\s*const configDir = yield\* resolveClaudeHomePath\(effectiveConfig, processEnv\);$/,
    reason: "a usage-limit key from the home path; the folder is never opened",
  },
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
    category: "other-app-folders",
    pattern:
      /path\.join\(localDirectory, "\.claude", "settings\.local\.json"\)|path\.join\(cwd, "\.claude", "settings(\.local)?\.json"\)/,
    reason:
      "a project's own .claude settings inside the user's repository; Claude's home settings are not read",
  },
  {
    path: "packages/provider-fx/src/server/skills.ts",
    category: "other-app-folders",
    pattern: /^ \* fx's menu order: managed `~\/\.fx\/skills`, then the workspace's `\.fx\/skills`/,
    reason: "a comment describing fx's own menu order; home folders are not read",
  },
  {
    path: "packages/provider-pi/src/server/fakePi.testkit.ts",
    category: "other-app-folders",
    pattern: /FAKE_SESSION_FILE = "\/fake\/\.pi\/agent\/sessions\//,
    reason: "a made-up session path in a test double, never opened",
  },
  {
    path: "packages/client-runtime/stories/ServerLifecycle.story.ts",
    category: "other-app-folders",
    pattern: /skill\("(lint|ship)", "user", "\/(repo|main)\/\.claude\/skills"\)/,
    reason: "made-up skill paths in a story fixture, never opened",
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
    path: "packages/provider-kiro/src/server/constants.ts",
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
  // Owner-approved 2026-12-19 (ADDRESS-REVIEW.md): names in code that are never fetched.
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
    category: "new-address" as const,
    pattern: /^\s*s\.homepage\s*= ["']https:\/\/t3tools\.com["']$/,
    reason: "the homepage field of a local CocoaPods spec; nothing fetches it",
  })),
  {
    path: "apps/server/src/cli/browser.ts",
    category: "new-address",
    pattern: /Effect\.fn\("cli\.browser\.open"\)/,
    reason: "a tracing span name, not a host",
  },
  {
    path: "apps/server/src/mcp/McpClientOAuth.ts",
    category: "new-address",
    pattern: /authorization\.hostname\.endsWith\("google\.com"\)/,
    reason: "a hostname check for Google's MCP sign-in quirk, not a request",
  },
  {
    path: "apps/server/src/mcp/AcpMcpStdioBridge.ts",
    category: "new-address",
    pattern: /^\s*\/\/ https:\/\/modelcontextprotocol\.io\/specification\//,
    reason: "a spec link in a comment",
  },
  {
    path: "apps/server/src/mcp/McpServerIcons.ts",
    category: "new-address",
    pattern: /\x60mcp\.axiom\.co\x60 falls back to \x60axiom\.co\x60/,
    reason: "an example in a comment",
  },
  {
    path: "apps/server/src/speech/cleanup/itn.ts",
    category: "new-address",
    pattern: /"foo dot com slash docs" is "foo\.com\/docs"/,
    reason: "an example in a comment",
  },
  {
    path: "packages/client-runtime/src/providerClients.ts",
    category: "new-address",
    pattern: /^\s*\/\/ ElevenLabs' two-bar mark from https:\/\/elevenlabs\.io\/brand\.$/,
    reason: "where the icon came from, in a comment",
  },
  {
    path: "packages/shared/src/readAloud.ts",
    category: "new-address",
    pattern: /such as \x60t3\.codes\/docs\x60, is read whole/,
    reason: "an example in a comment of how a host is read aloud",
  },
  {
    path: "apps/server/src/orchestration-v2/pullRequestWatch.ts",
    category: "new-address",
    pattern:
      /^\s*"The latest updates on your projects\. Learn more about \[Vercel for GitHub\]\(https:\/\/vercel\.link\/github-learn-more\)\."$/,
    reason:
      "owner-approved 2026-12-28: the text of Vercel's routine comment, compared with and never fetched",
  },
  {
    path: "apps/server/src/provider/antigravityUsageLimits.ts",
    category: "new-address",
    pattern:
      /^\s*url: "https:\/\/docs\.cloud\.google\.com\/gemini-enterprise\/client\/team\/admin\/manage-antigravity",$/,
    reason: "owner-approved 2026-12-28: a help link the owner can click, never fetched",
  },
  {
    path: "apps/server/src/provider/testFixtures/codexSoundWire.json",
    category: "new-address",
    pattern:
      /"openai\/downloadUrl": "https:\/\/sdmnttest\.oaiusercontent\.com\/(?:wav|dat)\?sig=private"/,
    reason: "owner-approved 2026-12-28: test data, never fetched",
  },
  {
    path: "apps/server/src/storageCleanup.ts",
    category: "new-address",
    pattern: /^\s*\/\/ https:\/\/bford\.info\/cachedir\/:/,
    reason: "owner-approved 2026-12-28: a spec link in a comment",
  },
  {
    path: "packages/shared/src/cloneUrl.ts",
    category: "new-address",
    pattern: /^\s*\["ssh\.github\.com", "github\.com"\],$/,
    reason: "owner-approved 2026-12-28: recognises GitHub's SSH host in an address the owner gives",
  },
  ...(["t3-name", "connect"] as const).map((category) => ({
    path: "apps/mobile/src/features/wrapped/wrappedWebBundle.generated.json",
    category,
    pattern: /^\s*"js": "/,
    reason:
      "minified code: T3 is a short variable name and GuestShareId an id type; the source it is built from is checked",
  })),
  {
    path: "packages/client-runtime/stories/ServerLifecycle.story.ts",
    category: "new-address",
    pattern:
      /^\s*transport: \{ type: "http", url: "https:\/\/mcp\.linear\.app\/v[12]", headers: \[\] \},$/,
    reason: "story fixture data, never requested",
  },
  {
    path: "apps/server/vite.config.ts",
    category: "native-loader",
    pattern: /^\s*\/\/ it imports koffi, which a single executable cannot load\.$/,
    reason: "a comment on why the Copilot SDK's in-process runtime is left out of the build",
  },
  // Owner-approved 2026-12-19: Windows-only native calls into system libraries.
  {
    path: "apps/desktop/package.json",
    category: "native-loader",
    pattern: /"koffi":/,
    reason: "owner-approved 2026-12-19: declares koffi for the Windows system calls allowed below",
  },
  {
    path: "apps/server/package.json",
    category: "native-loader",
    pattern: /"koffi":/,
    reason: "owner-approved 2026-12-19: declares koffi for the Windows system calls allowed below",
  },
  {
    path: "packages/shared/package.json",
    category: "native-loader",
    pattern: /"koffi":/,
    reason: "owner-approved 2026-12-19: declares koffi for the Windows system calls allowed below",
  },
  {
    path: "apps/desktop/src/app/DesktopCliCommand.ts",
    category: "native-loader",
    pattern: /koffi/,
    reason:
      "owner-approved 2026-12-19: koffi loads advapi32.dll and user32.dll to read and write the Windows user PATH; PowerShell is the fallback",
  },
  {
    path: "apps/desktop/src/main.ts",
    category: "native-loader",
    pattern: /import\("koffi"\)/,
    reason:
      "owner-approved 2026-12-19: hands koffi to the Windows PATH, user PATH and WSL registry readers",
  },
  {
    path: "apps/desktop/src/wsl/DesktopWslEnvironment.ts",
    category: "native-loader",
    pattern: /koffi/,
    reason:
      "owner-approved 2026-12-19: koffi loads advapi32.dll to read the WSL service registry keys on Windows",
  },
  {
    path: "apps/server/src/os-jank.ts",
    category: "native-loader",
    pattern: /requireForKoffi\("koffi"\)/,
    reason: "owner-approved 2026-12-19: hands koffi to the Windows registry PATH reader",
  },
  {
    path: "apps/server/src/process/externalLauncher.ts",
    category: "native-loader",
    pattern: /koffi/,
    reason:
      "owner-approved 2026-12-19: koffi probes the Win32 session and HKCR registry to open files in other apps on Windows",
  },
  {
    path: "apps/server/src/resourceTelemetry/windowsFixedDrives.ts",
    category: "native-loader",
    pattern: /koffi|ffi-rs/,
    reason:
      "owner-approved 2026-12-19: koffi loads kernel32.dll in a worker for the local disk list (GetLogicalDrives, GetVolumeInformationW) on Windows; nothing leaves the machine",
  },
  {
    path: "apps/server/src/resourceTelemetry/fixedDrives.raw.cjs",
    category: "native-loader",
    pattern: /koffi/,
    reason:
      "owner-approved 2026-12-19: the existing worker now lives in a separate source file. koffi loads kernel32.dll in a worker for the local disk list (GetLogicalDrives, GetVolumeInformationW) on Windows; nothing leaves the machine",
  },
  {
    path: "packages/shared/src/shell.ts",
    category: "native-loader",
    pattern: /koffi/,
    reason:
      "owner-approved 2026-12-19: koffi loads advapi32.dll to read the registry PATH for the login shell's environment on Windows",
  },
  {
    path: "apps/server/src/background/windowsKeepAwake.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason:
      "owner-approved 2026-12-19: ffi-rs loads kernel32 for SetThreadExecutionState, keeping Windows awake while agents work",
  },
  {
    path: "apps/server/src/process/windowsJob.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason:
      "owner-approved 2026-12-19: ffi-rs loads kernel32 job objects so child processes are cleaned up on Windows",
  },
  {
    path: "apps/server/src/process/windowsProcessEnvironment.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason:
      "owner-approved 2026-12-19: ffi-rs loads kernel32 and ntdll to read a Windows process's environment for the process table",
  },
  {
    path: "apps/server/src/process/windowsProcessNames.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason: "owner-approved 2026-12-19: ffi-rs loads kernel32 to read Windows process names",
  },
  {
    path: "apps/server/src/process/windowsProcessTable.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason: "owner-approved 2026-12-19: ffi-rs loads kernel32 to list Windows processes",
  },
  {
    path: "apps/server/src/process/windowsShellOpenWorker.ts",
    category: "native-loader",
    pattern: /requireForFfi\("ffi-rs"\)/,
    reason: "owner-approved 2026-12-19: ffi-rs calls ShellExecute to open files on Windows",
  },
  {
    path: "apps/server/src/process/windowsTcpListeners.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason:
      "owner-approved 2026-12-19: ffi-rs loads iphlpapi.dll for the list of listening ports on Windows",
  },
  // The phone cannot be built here, so its native modules keep their folder, module, package and
  // generated names until the first phone build can prove a rename (D82).
  ...[
    "t3-composer-editor",
    "t3-highlights",
    "t3-native-controls",
    "t3-preview-tunnel",
    "t3-review-diff",
    "t3-source-text",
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
    path: "apps/web/src/observability/browserTraceExporter.ts",
    category: "telemetry",
    pattern:
      /import \* as (OtlpExporter|OtlpTracer) from "effect\/observability\/\1";|typeof OtlpTracer\.make>|OtlpTracer\.make\(\{$/,
    reason:
      "posts the web client's spans to its own server's local trace route, never off the machine",
  },
  {
    path: "apps/server/src/http.ts",
    category: "telemetry",
    pattern: /OTLP_TRACES_PROXY_PATH/,
    reason:
      "the route that takes the web client's spans into the local trace file; it forwards nothing",
  },
  {
    path: "packages/shared/src/observability.ts",
    category: "telemetry",
    pattern:
      /import \* as (OtlpResource|OtlpTracer|OtlpSerialization) from "effect\/observability\/\1";|OtlpTracer\.(ScopeSpan|TraceData)/,
    reason: "types for decoding the web client's spans into the local trace file",
  },
  // Prose keepers: docs that must name T3 to stay true.
  ...["apps/mobile/deps/README.md", "apps/web/deps/README.md"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /-t3\.N\b|\bt3-fork\.json\b|\bt3Fork\./,
    reason:
      "the vendored fork tarballs' versions and the t3-fork.json and t3Fork fields inside them",
  })),
  {
    path: "docs/internals/12_mobile-navigation.md",
    category: "t3-name",
    pattern: /modules\/t3-native-controls\/ios\/T3NativeImageViewer\.swift/,
    reason: "a phone native module's file, renamed at the first phone build (D82)",
  },
  {
    path: "docs/user/tools.md",
    category: "t3-name",
    pattern: /`t3-code`|`t3-code-direct`/,
    reason: "the old MCP server names stay reserved, since history labels their tools as the app's",
  },
  {
    path: ".macroscope/ignore.md",
    category: "other-app-folders",
    pattern: /^\*\*\/\.claude\/skills\/\*\*$/,
    reason: "a review-bot ignore glob for skill folders checked into repos; nothing opens it",
  },
  ...[
    { path: "docs/user/providers-antigravity.md", pattern: /\.gemini|\.agents?\/skills/ },
    { path: "docs/user/providers-codex.md", pattern: /`~\/\.codex`/ },
    { path: "docs/user/providers-fx.md", pattern: /`~\/\.agents\/skills`/ },
    { path: "docs/user/providers-grok.md", pattern: /`~\/\.cursor\// },
    { path: "docs/user/providers-kiro.md", pattern: /`~\/\.kiro\/agents`/ },
  ].map((entry) => ({
    ...entry,
    category: "other-app-folders" as const,
    reason:
      "tells the user which folders the provider's own CLI or SDK loads; Orbicient opens none",
  })),
  // Keepers: old T3 spellings that stay on purpose (Global constraints of the rebrand).
  {
    path: ".macroscope/ignore.md",
    category: "t3-name",
    pattern: /t3-terminal|t3-highlights|t3_highlights|T3Highlights/,
    reason:
      "vendored and generated paths inside the phone's native modules, renamed at the first phone build (D82)",
  },
  {
    path: "patches/",
    category: "t3-name",
    pattern: /./,
    reason:
      "patch files keep their own notes and quoted third-party code, so hashes and history stay unchanged",
  },
  {
    path: "apps/desktop/resources/dmg/dmg-background-nightly.svg",
    category: "t3-name",
    pattern: /base64/,
    reason: "inline PNG data whose base64 happens to contain the letters T3",
  },
  {
    path: "apps/desktop/package.json",
    category: "native-loader",
    pattern: /"ffi-rs":/,
    reason: "declares ffi-rs for the system calls allowed below",
  },
  {
    path: "apps/server/package.json",
    category: "native-loader",
    pattern: /"ffi-rs":/,
    reason: "declares ffi-rs for the system calls allowed below",
  },
  {
    path: "packages/shared/package.json",
    category: "native-loader",
    pattern: /"ffi-rs":/,
    reason: "declares ffi-rs for the system calls allowed below",
  },
  {
    path: "packages/shared/src/managedPolicyFile.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason: "reads admin policy from the Windows registry through advapi32.dll",
  },
  {
    path: "apps/desktop/src/app/DesktopManagedPolicy.ts",
    category: "native-loader",
    pattern: /import\("ffi-rs"\)/,
    reason: "hands ffi-rs to the Windows registry policy reader",
  },
  {
    path: "apps/server/src/policy/ManagedPolicy.ts",
    category: "native-loader",
    pattern: /requireForFfi\("ffi-rs"\)/,
    reason: "hands ffi-rs to the Windows registry policy reader",
  },
  {
    path: "apps/desktop/src/backend/MacProcessAuditToken.ts",
    category: "native-loader",
    pattern: /import\("ffi-rs"\)/,
    reason: "asks macOS's libSystem which process is calling, by its audit token",
  },
  {
    path: "apps/desktop/src/electron/WindowsForeground.ts",
    category: "native-loader",
    pattern: /import\("ffi-rs"\)/,
    reason: "brings the window to the front through kernel32.dll and user32.dll",
  },
  {
    path: "apps/desktop/src/snapShot/GlobalShiftShortcutWorker.ts",
    category: "native-loader",
    pattern: /import\("ffi-rs"\)/,
    reason: "listens for the global Shift shortcut through user32.dll raw input",
  },
  {
    path: "apps/server/src/vcs/CheckoutCloner.ts",
    category: "native-loader",
    pattern: /ffi-rs/,
    reason: "clones a checkout copy-on-write with macOS's clonefile in libSystem",
  },
  {
    path: "apps/mobile/modules/t3-highlights/nitrogen/generated/android/",
    category: "native-loader",
    pattern: /System\.loadLibrary\("t3highlights"\)/,
    reason: "loads the syntax highlighter this module bundles",
  },
  {
    path: "apps/mobile/modules/t3-terminal/android/src/main/java/expo/modules/t3terminal/GhosttyBridge.kt",
    category: "native-loader",
    pattern: /System\.loadLibrary\("(?:ghostty-vt|t3terminal)"\)/,
    reason: "loads the terminal emulator libraries this module bundles",
  },
  // Visible T3 names that stay T3's: the app reads or writes them under these names.
  ...["docs/", "apps/web/src/i18n/translations/", "apps/mobile/src/i18n/translations/"].map(
    (path) => ({
      path,
      category: "t3-name" as const,
      pattern: /\bt3\.json\b/,
      reason:
        "t3.json is the project file the app reads and writes; orbicient.json is only read as the first fork's fallback (patch 0402)",
    }),
  ),
  {
    path: "docs/",
    category: "t3-name",
    pattern: /\bt3-json\.md\b/,
    reason: "the page that documents t3.json is named after that file",
  },
  ...["docs/", "SECURITY.md", "apps/mobile/README.md", "evals/", "skills/"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /\bT3CODE_(?!HOME\b|PORT\b|HOST\b|INSTALL_BIN_DIR\b)[A-Z0-9_]+/,
    reason:
      "a setting the server reads under T3's variable name; only the home, port, host and command-folder variables are Orbicient's own",
  })),
  ...["docs/", "apps/mobile/README.md"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /\bT3_(?!SERVICE_LAUNCHER_CONTEXT\b|BOOT_SERVICE_UNIT\b)[A-Z0-9_]+/,
    reason:
      "a variable that project scripts, scenario runs or native-client builds read under T3's name",
  })),
  ...["docs/", "AGENTS.md"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /\bt3code\/(?:no|require)-[a-z-]+/,
    reason: "a lint rule's name; the lint prefix stays T3's",
  })),
  ...["docs/", ".macroscope/"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /@t3tools\//,
    reason: "T3's package scope, which the workspace packages keep",
  })),
  ...["SECURITY.md", "docs/internals/05_remote.md"].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /`t3code-peer-link`|`T3-Mode-Limit`/,
    reason: "the OAuth client id and HTTP header the server uses under T3's names",
  })),
  {
    path: "docs/internals/02_effect-services.md",
    category: "t3-name",
    pattern: /T3ProjectFileLoader\.ts|"t3\/area\/Foo"/,
    reason: "a source file's name and the service-tag form T3's code uses",
  },
  {
    path: "docs/internals/15_testing.md",
    category: "t3-name",
    pattern: /\.\/t3(?:-mobile)?\.ts`|`t3\.(?:project|thread|open)\b/,
    reason: "the scenario harness's files and object, named as T3's code names them",
  },
  {
    path: ".agents/skills/test-app/SKILL.md",
    category: "t3-name",
    pattern: /`window\.t3dev\./,
    reason: "the dev-build hook T3's web client exposes under this name",
  },
  {
    path: ".agents/skills/test-app/references/sqlite-fixtures.md",
    category: "t3-name",
    pattern: /scripts\/t3-sqlite-state\.ts|\/tmp\/t3-seed\.sql/,
    reason: "T3's state script, named as the repository names it, and its seed file",
  },
  {
    path: ".macroscope/ignore.md",
    category: "t3-name",
    pattern: /^# ---- t3code ----$/,
    reason: "a section header in the code-review bot's ignore list, which users never see",
  },
  {
    path: "apps/mobile/README.md",
    category: "t3-name",
    pattern: /~\/\.cache\/t3code\/native-clients|~\/\.config\/t3-task-cache\//,
    reason: "build caches the native-client helper keeps under T3's names",
  },
  {
    path: "apps/mobile/deps/README.md",
    category: "t3-name",
    pattern: /t3-screens-fork|pack:t3|pack-t3\.mjs|\/t3code\/apps\/mobile\/deps|fork\/t3-mobile/,
    reason:
      "maintainer notes on T3's forks of two native dependencies, named as those forks name them",
  },
  {
    path: "docs/user/appearance.md",
    category: "t3-name",
    pattern: /`orbicient theme set t3-chat`/,
    reason: "the built-in theme's id",
  },
  {
    path: "docs/user/remote-access.md",
    category: "t3-name",
    pattern: /`t3code\/moved\/…`/,
    reason: "the branch prefix handoffs push, which stays T3's",
  },
  {
    path: "evals/mcp-tool-use/README.md",
    category: "t3-name",
    pattern:
      /github\.com\/pingdotgg\/t3code\/(?:pull|issues)\/\d+|worktree named `t3code`|\bon T3 as of `[0-9a-f]+`/,
    reason:
      "eval cases cite the T3 issues and pull requests they came from, the captured template's folder, and a result recorded on T3's code",
  },
  {
    path: "README.md",
    category: "t3-name",
    pattern: /built on T3 Code by T3 Tools, Inc\.; it is an unofficial project/,
    reason:
      "credits the upstream project and says Orbicient is unofficial, as T3's trademark terms ask of forks",
  },
  {
    path: "apps/mobile/assets/widget/T3Mark.svg",
    category: "t3-name",
    pattern: /T3Mark\.svg$/,
    reason:
      "the widget asset's file name, which the widget build plugin reads; its content is Orbicient's mark (own file)",
  },
  // Task 5d: the last privacy forms that stay, each with what it does and does not open.
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
    category: "other-app-folders",
    pattern:
      /^\s*(?:configDir \?\? |: )path\.join\(yield\* HostProcess\.HomeDirectory, "\.claude"\),$/,
    reason:
      "D38: the transcript of a session Orbicient launched, found by its id under the Claude home Orbicient hands Claude; resume, fork, rewind and missed-message checks need the file; owner-approved 2026-12-19: read-only lookup of the session's own transcript",
  },
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
    category: "other-app-secrets",
    pattern:
      /Claude merges this list from every settings source, so a server from `\.claude\.json`, a$/,
    reason:
      "says why a server is denied by name: Claude merges its own files, which Orbicient neither opens nor edits",
  },
  {
    path: "apps/server/src/provider/Drivers/ClaudeSkills.ts",
    category: "other-app-secrets",
    pattern:
      /T3 read the signed-in account from Claude's `\.claude\.json`; Orbicient never opens it/,
    reason: "the comment 0112 adds to say Orbicient never opens Claude's account file",
  },
  {
    path: "apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts",
    category: "private-endpoints",
    pattern: /CLIProxyAPI nests upstream errors in its message; only its own cooldown counts\./,
    reason:
      "reads the 429 text Claude prints when the user's own ANTHROPIC_BASE_URL gateway answers; Orbicient calls no endpoint",
  },
  {
    path: "apps/server/src/provider/codexUsageLimits.ts",
    category: "private-endpoints",
    pattern: /when a proxy such as CLIProxyAPI strips the rate-limit snapshot/,
    reason: "reads the reset time from Codex's own error text; Orbicient calls no endpoint",
  },
  {
    path: "apps/server/scripts/record-claude-agent-sdk-replay-fixture.ts",
    category: "private-endpoints",
    pattern: /Record with ANTHROPIC_BASE_URL at a CLIProxyAPI hub/,
    reason:
      "maintainer note on how T3 recorded the usage-limit replay fixture; the script only runs Claude",
  },
  {
    path: "apps/server/src/serverSettings.ts",
    category: "private-endpoints",
    pattern: /Older clients decode only "cliproxy" sources|source\.kind === "cliproxy"/,
    reason:
      "inert stored kind: 0113 and 0124 removed the hub reader and its dialog, so no code calls a hub; kept so T3's shared contracts and tests stay unchanged",
  },
  {
    path: "packages/contracts/src/environment.ts",
    category: "private-endpoints",
    pattern: /not only "cliproxy"/,
    reason: "the same inert stored kind, named in a capability's comment",
  },
  {
    path: "packages/contracts/src/providerUsageLimits.ts",
    category: "private-endpoints",
    pattern: /kind: Schema\.Literals\(\["cliproxy", "http"\]\)/,
    reason: "the same inert stored kind, decoded so saved settings still load",
  },
  {
    path: "packages/contracts/src/settings.ts",
    category: "private-endpoints",
    pattern: /kind: Schema\.Literals\(\["cliproxy", "http"\]\)/,
    reason: "the same inert stored kind, decoded so saved settings still load",
  },
  {
    path: "packages/shared/src/usageLimits.ts",
    category: "private-endpoints",
    pattern: /source\.kind === "cliproxy"/,
    reason: "the same inert stored kind; no hub source can be read, so this never holds",
  },
  {
    path: "evals/mcp-tool-use/README.md",
    category: "private-endpoints",
    pattern: /Codex models ran through CLIProxyAPI/,
    reason: "records how upstream measured these past results. No Orbicient code runs it.",
  },
  {
    path: "docs/user/workflows.md",
    category: "other-app-folders",
    pattern: /your agent's skills folder \(e\.g\. `~\/\.claude\/skills\/`/,
    reason: "tells the user where their own agent loads skills; Orbicient opens none",
  },
  {
    path: "orbicient/patches/series",
    category: "connect",
    pattern: /^01(?:08|14|15)-[\w-]*clerk[\w-]*\.patch$/,
    reason: "the names of the patches that remove Clerk",
  },
  ...[
    "apps/mobile/modules/t3-highlights/T3HighlightsNative.podspec",
    "apps/mobile/modules/t3-review-diff/T3ReviewDiffNative.podspec",
    "apps/mobile/modules/t3-source-text/T3SourceText.podspec",
    "apps/mobile/modules/t3-terminal/T3TerminalNative.podspec",
  ].map((path) => ({
    path,
    category: "t3-identity" as const,
    pattern: /^\s*s\.author\s*= /,
    reason:
      "the author field of a local CocoaPods spec, never sent or committed as; renamed at the first phone build (D82)",
  })),
  ...["apps/desktop/gnome-extension/metadata.json", "apps/desktop/gnome-extension/bundle.json"].map(
    (path) => ({
      path,
      category: "t3-identity" as const,
      pattern: /"uuid": "snap-shot@t3\.codes",$/,
      reason:
        "the GNOME extension's id, an address-shaped name nothing sends to; renaming it is deferred",
    }),
  ),
  ...[
    "AGENTS.md",
    "docs/operations/00_development.md",
    ".agents/skills/test-app/SKILL.md",
    ".agents/skills/test-mobile/SKILL.md",
  ].flatMap((path) =>
    (["t3-name", "other-app-folders"] as const)
      // 00_development's line also names T3CODE_ settings; the docs allowance for those covers it.
      .filter((category) => category !== "t3-name" || path !== "docs/operations/00_development.md")
      .map((category) => ({
        path,
        category,
        pattern:
          /`~\/\.t3` (?:is the developer's live T3 Code install|is T3 Code's live install|\(T3 Code's)/,
        reason:
          "the live T3 Code install warning: agents must never write to the owner's T3 Code data",
      })),
  ),
  ...[
    "evals/mcp-tool-use/README.md",
    "packages/source-control-github/src/shared/definition.ts",
    "packages/shared/src/FeatureFlags.ts",
    "apps/mobile/src/features/settings/components/SourceControlSignInSection.tsx",
  ].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /\bT3 Code for GitHub\b/,
    reason:
      "T3's GitHub app, named as GitHub lists it; Orbicient never signs in through it or links to installing it (patch 0175)",
  })),
  {
    path: "apps/server/src/background/KeepAwake.ts",
    category: "t3-name",
    pattern: /-Namespace T3 -PassThru/,
    reason: "a PowerShell type namespace inside the keep-awake script; nobody sees it",
  },
  {
    path: "scripts/orbicient/",
    category: "t3-name",
    pattern: /\bT3\b(?![ -]Code\b)/,
    reason: "the layer's own tooling names T3, the upstream it builds on and syncs with",
  },
  ...[
    "scripts/lib/dev-runner-lock.ts",
    "scripts/scenarios/start-app.ts",
    "scripts/seed-issue-21397.py",
    "apps/mobile/scripts/generate-device-stream.mts",
    "apps/mobile/scripts/sync-pierre-file-icons.mjs",
    "apps/server/stories/RunExecution.story.ts",
    "native/hyprland-snap-shot/src/ipc.rs",
    "scripts/metrics/core/report.ts",
  ].map((path) => ({
    path,
    category: "t3-name" as const,
    pattern: /\bT3\b(?![ -]Code\b)/,
    reason:
      "maintainer scripts, stories and unit-test data as T3 wrote them; no user or agent reads them",
  })),
];

const SKIPPED_FOLDERS = [".repos/"];

const ALLOWED_ADDRESSES_FILE = "orbicient/allowed-addresses.json";
const DEPENDENCY_POLICY_FILE = "orbicient/dependency-policy.json";
// The check and its own lists name everything they forbid, and the layer's data names what it swaps.
const SKIPPED_FILES: ReadonlySet<string> = new Set([
  "scripts/forbidden-patterns-check.ts",
  "orbicient/files/scripts/forbidden-patterns-check.ts",
  ALLOWED_ADDRESSES_FILE,
  DEPENDENCY_POLICY_FILE,
  "orbicient/brand.json",
  "orbicient/layer.json",
]);

const OWN_FILES_FOLDER = "orbicient/files/";
const LAYER_PATCH = /^orbicient\/patches\/[^/]+\.patch$/;

interface ScannedFile {
  readonly path: string;
  readonly text: string;
  readonly pathOnly?: boolean;
}

/** A file as the check reads it: `path` picks the rules and allowances, `source` is where hits are reported. */
interface FileView extends ScannedFile {
  readonly source: string;
}

/**
 * Reads the Orbicient layer as it ships. An own file under orbicient/files counts at the path it is
 * copied to. A patch counts only for the lines it adds, under the file its `+++ b/` header names;
 * its removed and context lines are not read, and its line numbers stay the patch's own.
 */
function layerViews(file: ScannedFile): Array<FileView> {
  if (file.path.startsWith(OWN_FILES_FOLDER)) {
    return [{ ...file, path: file.path.slice(OWN_FILES_FOLDER.length), source: file.path }];
  }
  if (!LAYER_PATCH.test(file.path) || file.pathOnly === true) {
    return [{ ...file, source: file.path }];
  }
  const lines = file.text.split("\n");
  const targets: Array<{ path: string; added: Array<string> }> = [];
  let current: Array<string> | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.startsWith("+++ ") && (lines[index - 1] ?? "").startsWith("--- ")) {
      const target = line.slice(4).replace(/\t.*$/, "");
      current = undefined;
      if (target.startsWith("b/")) {
        current = lines.map(() => "");
        targets.push({ path: target.slice(2), added: current });
      }
      continue;
    }
    if (current !== undefined && line.startsWith("+")) current[index] = line.slice(1);
  }
  return [
    { path: file.path, source: file.path, text: "", pathOnly: true },
    ...targets
      .filter((target) => isScannedPath(target.path))
      .map((target) => ({
        path: target.path,
        source: file.path,
        text: target.added.join("\n"),
      })),
  ];
}

/** Whether a path's own name is checked: every file outside vendored and skipped folders. */
export function isNamedPath(path: string): boolean {
  if (SKIPPED_FILES.has(path)) return false;
  for (const folder of SKIPPED_FOLDERS) {
    if (path.startsWith(folder)) return false;
  }
  return !path.includes("node_modules/");
}

/** Whether a repo-relative path is code, config or docs this check reads. */
export function isScannedPath(path: string): boolean {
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
 * `pathCategories` also check each file's path, reported as line 0. A `pathOnly` file (binary, or a test) has only its path checked.
 * Layer files are read as they ship (see `layerViews`).
 */
export function findForbiddenHits(input: {
  readonly files: ReadonlyArray<ScannedFile>;
  readonly rules: ReadonlyArray<ForbiddenRule>;
  readonly allowed: ReadonlyArray<AllowedHit>;
  readonly pathCategories?: ReadonlySet<ForbiddenCategory>;
}): { hits: Array<ForbiddenHit>; unusedAllowances: Array<AllowedHit> } {
  const hits: Array<ForbiddenHit> = [];
  const usedAllowances = new Set<AllowedHit>();

  for (const file of input.files.flatMap(layerViews)) {
    const visible = isVisibleSurface(file.path);
    const shipped = isShippedCode(file.path);
    const rules = input.rules.filter(
      (rule) =>
        (visible || !VISIBLE_CATEGORIES.has(rule.category) || rule.everywhere === true) &&
        (shipped || !SHIPPED_CATEGORIES.has(rule.category)),
    );
    const pathRules = input.rules.filter(
      (rule) =>
        input.pathCategories?.has(rule.category) === true &&
        (visible || !VISIBLE_CATEGORIES.has(rule.category)),
    );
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
          path: file.source,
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

const AddressGroup = Schema.Struct({
  purpose: Schema.String,
  hosts: Schema.Array(Schema.String),
});

const AllowedAddressesSchema = Schema.Struct({
  note: Schema.String,
  providerSources: AddressGroup,
  groups: Schema.Array(AddressGroup),
});

/** The approved outside hosts by purpose; `providerSources` is each provider's own download source. A `*.` host covers its subdomains. */
export type AllowedAddresses = typeof AllowedAddressesSchema.Type;

const DependencyPolicySchema = Schema.Struct({
  deny: Schema.Array(Schema.String),
  approved: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      purpose: Schema.String,
      approvedOn: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
    }),
  ),
});

/** Libraries that always fail, and new libraries the owner approved, each with its purpose and date. */
export type DependencyPolicy = typeof DependencyPolicySchema.Type;

const PackageManifest = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  optionalDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  peerDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PackageManifest));

/** Code that ships in an app: apps and packages, without their docs and build scripts. */
export function isShippedCode(path: string): boolean {
  return (
    (path.startsWith("apps/") || path.startsWith("packages/")) &&
    isScannedPath(path) &&
    !/\.mdx?$/.test(path) &&
    !path.includes("/scripts/")
  );
}

const URL_HOST = /\b(?:https?|wss?):\/\/([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
const QUOTED_NAME = /["'`]((?:[A-Za-z0-9-]+\.)+([A-Za-z0-9-]+))(?=["'`/:])/g;
// A quoted name with one of these endings is a host wherever it appears.
const ALWAYS_HOST_ENDING = /^(?:com|org|net|io|ai|co|gg|codes)$/;
const ADDRESS_WORD =
  /^(?:host|hosts|hostname|url|urls|uri|domain|domains|origin|origins|endpoint|endpoints)$/;
const QUOTED_TEXT = /(["'`])(?:\\.|(?!\1).)*\1/g;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|#)/;

/** Whether code on the line, outside its strings, names a host, URL, domain, origin or endpoint. */
const namesAnAddress = (lineText: string): boolean =>
  (lineText.replace(QUOTED_TEXT, "").match(/[A-Za-z_$][\w$]*/g) ?? []).some((identifier) =>
    ADDRESS_WORD.test(
      identifier
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .toLowerCase()
        .split("_")
        .findLast((word) => word !== "") ?? "",
    ),
  );

/**
 * Most top-level domains are everyday words, so event, symbol and translation names end in them too
 * ("thread.pin", "query.open:1"). Past the always-host endings, a name counts only with a path or a
 * host, URL or domain named in code on its line; mixed case, reverse-domain IDs, keys and comments never.
 */
function isQuotedHost(lineText: string, match: RegExpMatchArray): boolean {
  const name = match[1] ?? "";
  const labels = name.split(".");
  if (ALWAYS_HOST_ENDING.test(match[2] ?? "")) return true;
  if (!TOP_LEVEL_DOMAINS.has(match[2] ?? "") || name !== name.toLowerCase()) return false;
  if (ALWAYS_HOST_ENDING.test(labels[0] ?? "") || COMMENT_LINE.test(lineText)) return false;
  const end = (match.index ?? 0) + match[0].length;
  if (lineText[end] === "/") return true;
  if (lineText[end + 1] === ":") return false;
  return namesAnAddress(lineText);
}

const isReservedHost = (host: string): boolean =>
  host === "localhost" ||
  /\.(?:localhost|test|invalid|example|local)$/.test(host) ||
  /(?:^|\.)example\.(?:com|net|org)$/.test(host) ||
  /^\d+(?:\.\d+){3}$/.test(host);

const hostListed = (host: string, hosts: ReadonlyArray<string>): boolean =>
  hosts.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) : host === entry));

/**
 * Every outside host in shipped code that is neither approved nor a provider's own download source,
 * plus `new-address` allowances nothing used. An allowance covers a name that is never fetched.
 */
export function findAddressHits(input: {
  readonly files: ReadonlyArray<ScannedFile>;
  readonly allowed: AllowedAddresses;
  readonly allowances?: ReadonlyArray<AllowedHit>;
}): { hits: Array<ForbiddenHit>; unusedAllowances: Array<AllowedHit> } {
  const approved = [
    ...input.allowed.providerSources.hosts,
    ...input.allowed.groups.flatMap((group) => group.hosts),
  ];
  const allowances = (input.allowances ?? []).filter((entry) => entry.category === "new-address");
  const usedAllowances = new Set<AllowedHit>();
  const hits: Array<ForbiddenHit> = [];
  for (const file of input.files.flatMap(layerViews)) {
    if (file.pathOnly === true || !isShippedCode(file.path)) continue;
    const lines = file.text.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const lineText = lines[index] ?? "";
      const hosts = new Set<string>();
      for (const pattern of [URL_HOST, QUOTED_NAME]) {
        for (const match of lineText.matchAll(pattern)) {
          const end = (match.index ?? 0) + match[0].length;
          // A host cut short by an interpolation, as in `api.${domain}`, is not an address.
          if (/^\.(?:\$\{|\{)/.test(lineText.slice(end))) continue;
          if (pattern === QUOTED_NAME && !isQuotedHost(lineText, match)) continue;
          hosts.add((match[1] ?? "").toLowerCase());
        }
      }
      for (const host of hosts) {
        if (isReservedHost(host) || hostListed(host, approved)) continue;
        const allowance = allowances.find(
          (entry) =>
            (entry.path.endsWith("/")
              ? file.path.startsWith(entry.path)
              : entry.path === file.path) && matches(entry.pattern, lineText),
        );
        if (allowance !== undefined) {
          usedAllowances.add(allowance);
          continue;
        }
        hits.push({
          category: "new-address",
          path: file.source,
          line: index + 1,
          text: lineText.trim().slice(0, 160),
          reason: `${host} is not on ${ALLOWED_ADDRESSES_FILE}`,
        });
      }
    }
  }
  return { hits, unusedAllowances: allowances.filter((entry) => !usedAllowances.has(entry)) };
}

const globPattern = (glob: string): RegExp =>
  new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")}$`);

const manifestPackages = (text: string) =>
  Option.match(decodeManifest(text), {
    onNone: () => ({ name: undefined, dependencies: [] }),
    onSome: (manifest) => ({
      name: manifest.name,
      dependencies: [
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
        ...Object.keys(manifest.optionalDependencies ?? {}),
        ...Object.keys(manifest.peerDependencies ?? {}),
      ],
    }),
  });

/** Every library a set of package.json files depends on. */
export function dependencyNames(manifests: ReadonlyArray<string>): Set<string> {
  return new Set(manifests.flatMap((text) => manifestPackages(text).dependencies));
}

/**
 * Denied libraries, and libraries neither in `previousPackages` (the comparison commit's) nor
 * approved, named in package.json files. `descriptions` gives a new library's purpose.
 */
export function findDependencyHits(input: {
  readonly manifests: ReadonlyArray<{ readonly path: string; readonly text: string }>;
  readonly previousPackages: ReadonlySet<string>;
  readonly policy: DependencyPolicy;
  readonly descriptions?: ReadonlyMap<string, string>;
}): Array<ForbiddenHit> {
  const denied = input.policy.deny.map((glob) => ({ glob, pattern: globPattern(glob) }));
  const approved = new Set(input.policy.approved.map((entry) => entry.name));
  const parsed = input.manifests.map((manifest) => ({
    ...manifest,
    ...manifestPackages(manifest.text),
  }));
  const workspacePackages = new Set(parsed.flatMap((manifest) => manifest.name ?? []));
  const hits: Array<ForbiddenHit> = [];
  for (const manifest of parsed) {
    const lines = manifest.text.split("\n");
    for (const name of new Set(manifest.dependencies)) {
      const denial = denied.find((entry) => entry.pattern.test(name));
      const isNew =
        !input.previousPackages.has(name) && !workspacePackages.has(name) && !approved.has(name);
      if (denial === undefined && !isNew) continue;
      const index = lines.findIndex((line) => line.includes(`"${name}"`));
      hits.push({
        category: "dependency",
        path: manifest.path,
        line: index + 1,
        text: (lines[index] ?? name).trim().slice(0, 160),
        reason:
          denial !== undefined
            ? `${name} is denied by ${DEPENDENCY_POLICY_FILE} (${denial.glob})`
            : `${name} is a new package since the comparison commit (${input.descriptions?.get(name) ?? "no description available"}); the owner approves each one in ${DEPENDENCY_POLICY_FILE}`,
      });
    }
  }
  return hits;
}

/** Whether the check fails: any hit, or any allowance nothing used. */
export function checkFails(input: {
  readonly hits: ReadonlyArray<ForbiddenHit>;
  readonly unusedAllowances: ReadonlyArray<AllowedHit>;
}): boolean {
  return input.hits.length > 0 || input.unusedAllowances.length > 0;
}

/** The check's printed report, hits listed line by line per category, and whether it fails. */
export function formatCheckReport(input: {
  readonly hits: ReadonlyArray<ForbiddenHit>;
  readonly unusedAllowances: ReadonlyArray<AllowedHit>;
  readonly filesScanned: number;
}): { readonly lines: ReadonlyArray<string>; readonly fails: boolean } {
  const lines: Array<string> = [];
  for (const category of Object.keys(CATEGORY_TITLES) as Array<ForbiddenCategory>) {
    const categoryHits = input.hits.filter((hit) => hit.category === category);
    lines.push(`\n${category} (${categoryHits.length}) — ${CATEGORY_TITLES[category]}`);
    for (const hit of categoryHits) {
      lines.push(`  ${hit.path}:${hit.line}  [${hit.reason}]  ${hit.text}`);
    }
  }

  const files = new Set(input.hits.map((hit) => hit.path)).size;
  lines.push(
    `\n${input.hits.length} forbidden hits in ${files} files (${input.filesScanned} files scanned).`,
  );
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

const runGit = Effect.fn("forbiddenPatterns.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [output, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make("git", args, { cwd }));
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        { concurrency: 2 },
      );
    }),
  );
  return { output, exitCode };
});

/** The libraries every package.json at `commit` depends on, or undefined when git cannot read them. */
const packagesAt = Effect.fn("forbiddenPatterns.packagesAt")(function* (
  cwd: string,
  commit: string,
) {
  const listing = yield* runGit(cwd, ["ls-tree", "-r", "-z", "--name-only", commit]);
  if (listing.exitCode !== 0) return undefined;
  const manifests: Array<string> = [];
  for (const manifestPath of listing.output.split("\0")) {
    if (!manifestPath.endsWith("package.json") || !isScannedPath(manifestPath)) continue;
    const shown = yield* runGit(cwd, ["show", `${commit}:${manifestPath}`]);
    if (shown.exitCode !== 0) return undefined;
    manifests.push(shown.output);
  }
  return dependencyNames(manifests);
});

const decodeAllowedAddresses = Schema.decodeEffect(Schema.fromJsonString(AllowedAddressesSchema));
const decodeDependencyPolicy = Schema.decodeEffect(Schema.fromJsonString(DependencyPolicySchema));

const runCheck = Effect.fn("forbiddenPatterns.run")(function* (packagesSince: string) {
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

  const files: Array<{ path: string; text: string; pathOnly: boolean }> = [];
  for (const relativePath of listing.paths.filter(isNamedPath)) {
    const pathOnly = { path: relativePath, text: "", pathOnly: true };
    if (!isScannedPath(relativePath)) {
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
    files.push({ path: relativePath, text: read.value, pathOnly: false });
  }
  const filesRead = files.filter((file) => !file.pathOnly).length;
  if (filesRead === 0) {
    yield* Console.error("No files were scanned; nothing was checked.");
    yield* Effect.sync(() => (process.exitCode = 1));
    return;
  }

  let comparison = packagesSince;
  if (comparison === "") {
    const mergeBase = yield* runGit(repoRoot, ["merge-base", "HEAD", "origin/main"]);
    comparison = mergeBase.exitCode === 0 ? mergeBase.output.trim() : "";
  }
  const previousPackages = comparison === "" ? undefined : yield* packagesAt(repoRoot, comparison);
  if (previousPackages === undefined) {
    yield* Console.error(
      `Could not read the packages at ${comparison || "the merge-base of HEAD and origin/main"}; pass --packages-since <commit>. Nothing was checked.`,
    );
    yield* Effect.sync(() => (process.exitCode = 1));
    return;
  }

  const allowedAddresses = yield* decodeAllowedAddresses(
    yield* fs.readFileString(path.join(repoRoot, ALLOWED_ADDRESSES_FILE)),
  );
  const dependencyPolicy = yield* decodeDependencyPolicy(
    yield* fs.readFileString(path.join(repoRoot, DEPENDENCY_POLICY_FILE)),
  );
  const readFiles = files.filter((file) => !file.pathOnly);
  const manifests = readFiles.filter((file) => file.path.endsWith("package.json"));

  const descriptions = new Map<string, string>();
  for (const manifest of manifests) {
    for (const name of dependencyNames([manifest.text])) {
      if (previousPackages.has(name) || descriptions.has(name)) continue;
      for (const folder of [path.dirname(manifest.path), "."]) {
        const installed = yield* fs
          .readFileString(path.join(repoRoot, folder, "node_modules", name, "package.json"))
          .pipe(Effect.option);
        const description = Option.flatMap(installed, (text) =>
          Option.flatMap(decodeManifest(text), (parsed) =>
            Option.fromNullishOr(parsed.description),
          ),
        );
        if (Option.isSome(description)) {
          descriptions.set(name, description.value);
          break;
        }
      }
    }
  }

  const found = findForbiddenHits({
    files,
    rules: FORBIDDEN_RULES,
    allowed: ALLOWED_HITS.filter((entry) => entry.category !== "new-address"),
    pathCategories: PATH_CATEGORIES,
  });
  const addresses = findAddressHits({
    files: readFiles,
    allowed: allowedAddresses,
    allowances: ALLOWED_HITS,
  });
  const hits = [
    ...found.hits,
    ...addresses.hits,
    ...findDependencyHits({ manifests, previousPackages, policy: dependencyPolicy, descriptions }),
  ];

  const report = formatCheckReport({
    hits,
    unusedAllowances: [...found.unusedAllowances, ...addresses.unusedAllowances],
    filesScanned: filesRead,
  });
  for (const line of report.lines) yield* Console.log(line);
  if (report.fails) {
    yield* Effect.sync(() => (process.exitCode = 1));
  }
});

const command = Command.make(
  "forbidden-patterns-check",
  {
    packagesSince: Flag.String("packages-since").pipe(
      Flag.withDescription(
        "Commit whose packages count as already approved; a package added since then is flagged. Defaults to the merge-base of HEAD and origin/main.",
      ),
      Flag.withDefault(""),
    ),
  },
  ({ packagesSince }) => runCheck(packagesSince),
).pipe(
  Command.withDescription(
    "List code that reads other apps' secrets or folders, calls private provider endpoints, sends telemetry, fetches from T3, uses T3 Connect, shows T3's name, reaches an unapproved outside address, depends on a denied or new library, or loads a native library; fail while any remain.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
