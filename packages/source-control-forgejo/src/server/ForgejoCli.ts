import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Result from "effect/Result";
import { VcsProcessExitError } from "@orbicient/contracts";
import { decodeJsonResult } from "@orbicient/shared/schemaJson";
import * as SourceControlHost from "@orbicient/source-control-core/server/SourceControlHost";
import type { SourceControlProviderContext } from "@orbicient/source-control-core/server/SourceControlProvider";

// A Gitea list page can hold 50 pull request bodies; gt's output is otherwise capped at 1 MB.
const API_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

const encodeApiBody = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isVcsProcessExitError = Schema.is(VcsProcessExitError);

export class ForgejoCliError extends Schema.TaggedError<ForgejoCliError>()("ForgejoCliError", {
  command: Schema.Literal("gt"),
  cwd: Schema.String,
  detail: Schema.String,
  userFacingDetail: Schema.optional(Schema.String),
  reason: Schema.optional(
    Schema.Literals([
      "missing-cli",
      // The executable on PATH is another program of the CLI's name.
      "wrong-cli",
      "authentication",
      "forbidden",
      "not-found",
      "rate-limit",
      "invalid-response",
    ]),
  ),
  httpStatus: Schema.optional(Schema.Int),
  cause: Schema.optional(Schema.Defect()),
}) {}

export const ForgejoLoginSchema = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  ssh_host: Schema.optional(Schema.String),
  user: Schema.String,
  default: Schema.String,
});

/** The fields of `gt auth status --json` that say which account each instance uses. */
export const GT_ACCOUNT_FIELDS = "host,user,active";

const GtAccountsSchema = Schema.Array(
  Schema.Struct({
    host: Schema.String,
    user: Schema.String,
    active: Schema.Boolean,
    verified: Schema.optional(Schema.NullOr(Schema.Boolean)),
    error: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

/** Undefined for anything but gt's JSON; signed out, gt prints an empty list. */
export function parseGtAccounts(raw: string) {
  const decoded = decodeJsonResult(GtAccountsSchema)(raw);
  return Result.isSuccess(decoded) ? decoded.success : undefined;
}

export function parseForgejoLogins(raw: string): ReadonlyArray<typeof ForgejoLoginSchema.Type> {
  return (parseGtAccounts(raw) ?? []).map((account) => ({
    name: account.user,
    url: account.host,
    user: account.user,
    default: String(account.active),
  }));
}

export interface ForgejoRepositoryInput {
  readonly cwd: string;
  readonly context?: SourceControlProviderContext;
  readonly repository?: string;
  readonly reference?: string;
  readonly host?: string;
}

export interface ForgejoRepository {
  readonly login: string;
  readonly repository: string;
  readonly baseUrl: string;
}

export interface ForgejoApiInput extends ForgejoRepositoryInput {
  readonly path: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: unknown;
}

export class ForgejoCli extends Context.Service<
  ForgejoCli,
  {
    readonly execute: (input: {
      readonly cwd: string;
      readonly args: ReadonlyArray<string>;
      readonly stdin?: string;
      readonly allowNonZeroExit?: boolean;
      readonly timeoutMs?: number;
      readonly maxOutputBytes?: number;
    }) => Effect.Effect<SourceControlHost.SourceControlProcessOutput, ForgejoCliError>;
    readonly listLogins?: (input: {
      readonly cwd: string;
      readonly remoteUrl?: string;
    }) => Effect.Effect<ReturnType<typeof parseForgejoLogins>, ForgejoCliError>;
    readonly resolveRepository: (
      input: ForgejoRepositoryInput,
    ) => Effect.Effect<ForgejoRepository, ForgejoCliError>;
    readonly api: (
      input: ForgejoApiInput,
    ) => Effect.Effect<SourceControlHost.SourceControlProcessOutput, ForgejoCliError>;
  }
>()("@orbicient/source-control-forgejo/server/ForgejoCli") {}

export const NO_DEFAULT_GT_SERVER =
  "Several gt servers are signed in and gt's default server has no account. Choose one with `gt config set default_host <server-url>`.";

/**
 * The gt login a repository named without its server goes to, as it went to tea's default
 * login: an account on gt's default instance, else on the only instance signed in.
 */
export function defaultGtLogin(
  logins: ReadonlyArray<typeof ForgejoLoginSchema.Type>,
  defaultHost: string,
) {
  const server = (url: string) => url.replace(/\/+$/, "").toLowerCase();
  const onDefault = logins.filter((login) => server(login.url) === server(defaultHost));
  const candidates = onDefault.length > 0 ? onDefault : logins;
  return new Set(candidates.map((login) => server(login.url))).size === 1
    ? (candidates.find((login) => login.default === "true") ?? candidates[0])
    : undefined;
}

/** Selects the account a resolved repository belongs to; an environment token names no user. */
export const gtAccountArgs = (repository: Pick<ForgejoRepository, "login" | "baseUrl">) => [
  "--host",
  repository.baseUrl,
  ...(repository.login ? ["--user", repository.login] : []),
];

export function parseForgejoRemote(value: string) {
  if (/^(?:https?|ssh):\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return {
        host: url.host.toLowerCase(),
        hostname: url.hostname.toLowerCase(),
        ssh: url.protocol === "ssh:",
        path: url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/, ""),
      };
    } catch {
      return null;
    }
  }
  // SCP remotes may omit the username; URL treats these as a custom scheme.
  const ssh = /^(?:[^@/]+@)?([^:/]+):([^/].*)$/.exec(value);
  return ssh?.[1] && ssh[2]
    ? {
        host: ssh[1].toLowerCase(),
        hostname: ssh[1].toLowerCase(),
        ssh: true,
        path: ssh[2].replace(/\.git$/, ""),
      }
    : null;
}

export function matchForgejoLogin(
  logins: ReturnType<typeof parseForgejoLogins>,
  remote: NonNullable<ReturnType<typeof parseForgejoRemote>>,
  requestedHost?: string,
  hostOnly = false,
) {
  let matches = [
    ...new Map(
      logins
        .filter((login) => {
          const url = parseForgejoRemote(login.url);
          if (!url) return false;
          if (requestedHost !== undefined && url.host !== requestedHost.toLowerCase()) return false;
          return remote.ssh
            ? login.ssh_host?.toLowerCase() === remote.host ||
                login.ssh_host?.toLowerCase() === remote.hostname ||
                url.hostname === remote.hostname
            : url.host === remote.host &&
                ((hostOnly && !remote.path) ||
                  !url.path ||
                  remote.path === url.path ||
                  remote.path.startsWith(`${url.path}/`));
        })
        .map((login) => [`${login.url}\n${login.name}`, login]),
    ).values(),
  ];
  if (!remote.ssh && remote.path) {
    // A root login matches every path on its host; the instance mounted deepest owns the remote.
    const depth = (login: (typeof matches)[number]) =>
      parseForgejoRemote(login.url)?.path.length ?? 0;
    const deepest = Math.max(...matches.map(depth));
    matches = matches.filter((login) => depth(login) === deepest);
  }
  return matches.length === 1
    ? matches[0]
    : new Set(matches.map((login) => login.url)).size === 1
      ? matches.find((login) => login.default === "true")
      : undefined;
}

export const make = Effect.gen(function* () {
  const { process } = yield* SourceControlHost.SourceControlHost;
  const execute: ForgejoCli["Service"]["execute"] = (input) =>
    process
      .run({
        ...input,
        operation: "ForgejoCli.execute",
        command: "gt",
        timeoutMs: input.timeoutMs ?? 30_000,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ForgejoCliError({
              command: "gt",
              cwd: input.cwd,
              cause,
              ...(cause._tag === "VcsProcessSpawnError"
                ? { reason: "missing-cli" as const }
                : cause._tag === "VcsProcessExitError" && cause.failureKind === "authentication"
                  ? { reason: "authentication" as const }
                  : {}),
              detail:
                cause._tag === "VcsProcessSpawnError"
                  ? "Install Gitea CLI (`gt` 2.0 or later) and retry."
                  : cause._tag === "VcsProcessExitError" && cause.failureKind === "authentication"
                    ? "Authenticate this server with `gt auth login`."
                    : "Forgejo CLI command failed.",
            }),
        ),
      );

  const listLogins: NonNullable<ForgejoCli["Service"]["listLogins"]> = Effect.fn(
    "ForgejoCli.listLogins",
  )(function* (input) {
    const accounts = yield* execute({
      cwd: input.cwd,
      args: ["auth", "status", "--json", GT_ACCOUNT_FIELDS],
      allowNonZeroExit: true,
    });
    if (Number(accounts.exitCode) !== 0) {
      // With --json gt exits 0 even signed out. One that also rejects `version` is another
      // program of that name, such as Graphite's CLI; a Gitea CLI that answers it is broken.
      const version = yield* execute({ cwd: input.cwd, args: ["version"] }).pipe(Effect.result);
      if (Result.isSuccess(version))
        return yield* new ForgejoCliError({
          command: "gt",
          cwd: input.cwd,
          detail:
            "`gt auth status` failed. Run it on the Orbicient Code server to see what gt reports.",
        });
      // Only a rejected command says so; a gt that could not be asked fails as it did.
      if (!isVcsProcessExitError(version.failure.cause)) return yield* version.failure;
      return yield* new ForgejoCliError({
        command: "gt",
        cwd: input.cwd,
        reason: "wrong-cli",
        detail:
          "The `gt` on this server's PATH is not the Gitea CLI. Install Gitea CLI (`gt` 2.0 or later) and retry.",
      });
    }
    const logins = parseForgejoLogins(accounts.stdout);
    const remote = input.remoteUrl ? parseForgejoRemote(input.remoteUrl) : null;
    if (!remote?.ssh) return logins;
    // Only an instance's `ssh_host` setting maps an SSH alias to it. One named after the
    // remote matches without it; every other instance is asked.
    const sshHosts = new Map(
      yield* Effect.forEach(
        new Set(
          logins
            .map((login) => login.url)
            .filter((url) => parseForgejoRemote(url)?.hostname !== remote.hostname),
        ),
        (url) =>
          execute({
            cwd: input.cwd,
            args: ["config", "get", "ssh_host", "--host", url],
            allowNonZeroExit: true,
          }).pipe(
            Effect.map(
              (result) => [url, Number(result.exitCode) === 0 ? result.stdout.trim() : ""] as const,
            ),
          ),
        { concurrency: 4 },
      ),
    );
    return logins.map((login) => {
      const ssh_host = sshHosts.get(login.url);
      return ssh_host ? { ...login, ssh_host } : login;
    });
  });

  const resolveTarget = Effect.fn("ForgejoCli.resolveTarget")(function* (
    input: ForgejoRepositoryInput,
    hostOnly = false,
  ) {
    const referenceRemote = input.reference ? parseForgejoRemote(input.reference) : null;
    let remoteUrl = [input.reference, input.repository, input.context?.remoteUrl].find(
      (value) => value && parseForgejoRemote(value),
    );
    let remote =
      referenceRemote ??
      (input.repository ? parseForgejoRemote(input.repository) : null) ??
      (input.context ? parseForgejoRemote(input.context.remoteUrl) : null);
    if (!remote && (!input.repository || input.host)) {
      const result = yield* process
        .run({
          operation: "ForgejoCli.remote",
          command: "git",
          args: input.host ? ["remote", "-v"] : ["remote", "get-url", "origin"],
          cwd: input.cwd,
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ForgejoCliError({
                command: "gt",
                cwd: input.cwd,
                detail: "Could not resolve the Forgejo repository remote.",
                cause,
              }),
          ),
        );
      if (input.host) {
        const matchingUrls = [
          ...new Set(
            result.stdout.split("\n").flatMap((line) => {
              // Partial clones append the promisor filter, e.g. `(fetch) [blob:none]`.
              const url = /^\S+\s+(https?:\/\/\S+)\s+\(fetch\)(?:\s+\[[^\]]+\])?$/.exec(
                line.trim(),
              )?.[1];
              return url && parseForgejoRemote(url)?.host === input.host?.toLowerCase()
                ? [url]
                : [];
            }),
          ),
        ];
        const origins = [...new Set(matchingUrls.map((url) => new URL(url).origin))];
        remoteUrl =
          matchingUrls.length === 1
            ? matchingUrls[0]
            : origins.length === 1
              ? origins[0]
              : undefined;
      } else {
        remoteUrl = result.stdout.trim();
      }
      remote = remoteUrl ? parseForgejoRemote(remoteUrl) : null;
    }
    if (
      input.host &&
      !remote?.ssh &&
      remote?.host !== input.host.toLowerCase() &&
      remote?.hostname !== input.host.toLowerCase()
    )
      remote = {
        host: input.host.toLowerCase(),
        hostname: input.host.split(":")[0] ?? input.host,
        ssh: false,
        path: remote?.path ?? "",
      };
    const requestedHost = input.host ?? input.context?.requestedHost;
    const matchHostOnly = hostOnly || (!!input.host && !remote?.path);
    const logins = yield* listLogins({
      cwd: input.cwd,
      ...(remote?.ssh && remoteUrl ? { remoteUrl } : {}),
    });
    let login = remote
      ? matchForgejoLogin(logins, remote, remote.ssh ? requestedHost : undefined, matchHostOnly)
      : new Set(logins.map((item) => item.url)).size === 1
        ? (logins.find((item) => item.default === "true") ?? logins[0])
        : undefined;
    // Publishing a new repository names no server. One server answers for itself above;
    // with several, gt's default instance decides.
    if (!login && !remote && logins.length > 0) {
      const answer = yield* execute({
        cwd: input.cwd,
        args: ["config", "get", "default_host"],
        allowNonZeroExit: true,
      });
      login = defaultGtLogin(logins, Number(answer.exitCode) === 0 ? answer.stdout.trim() : "");
      if (!login)
        return yield* new ForgejoCliError({
          command: "gt",
          cwd: input.cwd,
          reason: "authentication",
          detail: NO_DEFAULT_GT_SERVER,
        });
    }
    if (!login)
      return yield* new ForgejoCliError({
        command: "gt",
        cwd: input.cwd,
        reason: "authentication",
        detail:
          "No matching Forgejo login. Use `gt auth login` for this server. When several servers match, specify the repository's full server URL.",
      });
    if (hostOnly)
      return { login: login.name, repository: "", baseUrl: login.url.replace(/\/+$/, "") };
    const path =
      referenceRemote?.path ??
      (input.repository && !parseForgejoRemote(input.repository)
        ? input.repository
        : remote?.path) ??
      "";
    const basePath = new URL(login.url).pathname.replace(/^\/+|\/+$/g, "");
    const relativePath =
      basePath && path.split("/").length > 2 && path.startsWith(`${basePath}/`)
        ? path.slice(basePath.length + 1)
        : path;
    const repositoryPath = relativePath.replace(/\/pulls\/\d+.*$/, "").replace(/\.git$/, "");
    const repository = repositoryPath.includes("/")
      ? repositoryPath
      : `${login.user}/${repositoryPath}`;
    if (!/^[^/\s]+\/[^/\s]+$/.test(repository))
      return yield* new ForgejoCliError({
        command: "gt",
        cwd: input.cwd,
        detail: "Specify a Forgejo repository as owner/repository or its full server URL.",
      });
    return { login: login.name, repository, baseUrl: login.url.replace(/\/+$/, "") };
  });
  const resolveRepository = (input: ForgejoRepositoryInput) => resolveTarget(input);
  const api = Effect.fn("ForgejoCli.api")(function* (input: ForgejoApiInput) {
    const repository = yield* resolveTarget(
      input,
      input.path.replace(/^\/+/, "") === "user" && (!input.method || input.method === "GET"),
    );
    const stdin =
      input.body === undefined
        ? undefined
        : yield* encodeApiBody(input.body).pipe(
            Effect.mapError(
              (cause) =>
                new ForgejoCliError({
                  command: "gt",
                  cwd: input.cwd,
                  detail: "Could not encode the Forgejo request body.",
                  cause,
                }),
            ),
          );
    let path = input.path.replace(/^\/+/, "");
    if (input.repository && input.repository !== repository.repository) {
      // Repository identities retain the server mount path; API routes do not.
      const prefix = `repos/${input.repository.split("/").map(encodeURIComponent).join("/")}`;
      if (path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`)) {
        path = `repos/${repository.repository.split("/").map(encodeURIComponent).join("/")}${path.slice(prefix.length)}`;
      }
    }
    const result = yield* execute({
      cwd: input.cwd,
      args: [
        "api",
        "--include",
        ...gtAccountArgs(repository),
        "--method",
        input.method ?? "GET",
        ...(input.body === undefined ? [] : ["--input", "-"]),
        `${repository.baseUrl}/api/v1/${path}`,
      ],
      ...(stdin === undefined ? {} : { stdin }),
      allowNonZeroExit: true,
      maxOutputBytes: API_MAX_OUTPUT_BYTES,
    });
    // gt exits non-zero on an HTTP failure; the response status it printed says which.
    const status = Number(/^HTTP\/\S+ (\d{3})/m.exec(result.stderr)?.[1]);
    // Exit code 4 without a response: gt holds no usable credential for this server.
    const signedOut = !status && Number(result.exitCode) === 4;
    // gt follows a read's redirect itself, so any status outside 2xx is the final answer, and a
    // failed exit after a 2xx means the response did not arrive whole.
    if (!status || status < 200 || status >= 300 || Number(result.exitCode) !== 0) {
      const body = result.stdout.trim();
      return yield* new ForgejoCliError({
        command: "gt",
        cwd: input.cwd,
        ...(status ? { httpStatus: status } : {}),
        ...(status === 401 || signedOut
          ? { reason: "authentication" as const }
          : status === 403
            ? { reason: "forbidden" as const }
            : status === 404
              ? { reason: "not-found" as const }
              : status === 429
                ? { reason: "rate-limit" as const }
                : {}),
        detail:
          status === 401 || status === 403 || signedOut
            ? "Forgejo denied access. Check this server's `gt auth status` credentials and permissions."
            : status === 404
              ? "Forgejo repository or pull request was not found."
              : status === 429
                ? "Forgejo API rate limit exceeded."
                : !status
                  ? "Forgejo API request failed without an HTTP status."
                  : status < 300
                    ? `Forgejo CLI failed after the server answered (HTTP ${status}).`
                    : body
                      ? `Forgejo API request failed (HTTP ${status}): ${body}`
                      : `Forgejo API request failed (HTTP ${status}).`,
      });
    }
    if (result.stdoutTruncated)
      return yield* new ForgejoCliError({
        command: "gt",
        cwd: input.cwd,
        reason: "invalid-response",
        detail: "Forgejo API response exceeded the output size limit.",
      });
    return result;
  });
  return ForgejoCli.of({ execute, listLogins, resolveRepository, api });
});

export const layer = Layer.effect(ForgejoCli, make);
