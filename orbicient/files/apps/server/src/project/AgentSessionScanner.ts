/**
 * Orbicient finds no agent sessions to import: listing them meant opening Claude Code's, Codex's
 * and Pi's own session folders and databases, which Orbicient never reads.
 */
import {
  AgentSessionImportSource,
  type AgentSessionProjectCandidate,
  type AgentSessionScanError,
  type AgentSessionScanResult,
} from "@t3tools/contracts/agentSessions";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const decodeImportedTranscriptPayload = Schema.decodeUnknownOption(
  Schema.Struct({
    cwd: Schema.optional(Schema.String),
    importedTranscripts: Schema.optional(Schema.Array(AgentSessionImportSource)),
  }),
);

type AgentSessionSource = AgentSessionProjectCandidate["sources"][number];

export interface AgentSessionThreadMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface AgentSessionThread {
  readonly source: AgentSessionSource;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerSessionId: string;
  readonly title: string;
  readonly model: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<AgentSessionThreadMessage>;
  readonly omittedMessageCount: number;
}

export type AgentSessionRecentThread =
  | {
      readonly _tag: "Importable";
      readonly thread: AgentSessionThread;
      readonly source: AgentSessionImportSource;
      /** The root's linked worktree the session ran in, or null when it ran in the root. */
      readonly worktree: { readonly path: string; readonly branch: string | null } | null;
    }
  | { readonly _tag: "AlreadyImported"; readonly source: AgentSessionImportSource }
  | { readonly _tag: "Duplicate"; readonly source: AgentSessionImportSource }
  | { readonly _tag: "Skipped"; readonly reason: AgentSessionSkipReason };

export type AgentSessionSkipReason =
  | "limit"
  | "unreadable"
  | "outside-project"
  | "nothing-to-import";

export class AgentSessionScanner extends Context.Service<
  AgentSessionScanner,
  {
    readonly scan: Effect.Effect<AgentSessionScanResult, AgentSessionScanError>;
    readonly recentThreads: (
      workspaceRoot: string,
      completedSources?: ReadonlyArray<AgentSessionImportSource>,
    ) => Stream.Stream<AgentSessionRecentThread, AgentSessionScanError>;
  }
>()("t3/project/AgentSessionScanner") {}

export const layer = Layer.succeed(
  AgentSessionScanner,
  AgentSessionScanner.of({
    scan: Effect.map(DateTime.now, (now) => ({
      candidates: [],
      scannedAt: DateTime.formatIso(now),
    })),
    recentThreads: () => Stream.empty,
  }),
);
