#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { FORBIDDEN_RULES, PATH_CATEGORIES, findForbiddenHits } from "./forbidden-patterns-check.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

const service =
  /^apps\/server\/src\/cloud\/(?:bootService|service(?:LauncherClient|Preflight|Protection|Protocol|SelectionLock)|userManagerOom|selfUpdate|pinnedRuntime)(?:\.test)?\.ts$/u;
export function toLocalPath(path: string) {
  if (service.test(path)) return path.replace("/cloud/", "/service/");
  return path
    .replaceAll("T3ProjectFile", "OrbicientProjectFile")
    .replaceAll("t3ProjectFile", "orbicientProjectFile");
}

export function classifyPath(path: string) {
  if (
    !/^[\w./@+()$ -]+$/u.test(path) ||
    path.split("/").some((part) => !part || part.startsWith("."))
  )
    return "protected";
  if (/^(?:apps\/(?:mobile-nitro|marketing)|infra)(?:\/|$)/u.test(path)) return "excluded";
  if (
    !service.test(path) &&
    /(?:\/(?:cloud|relay|telemetry)\/|DesktopClerk|HostEnrollment|ManagedRelay|ConnectDeviceApproval|T3Connect)/iu.test(
      path,
    )
  )
    return "excluded";
  if (
    !/^(?:apps\/(?:mobile|desktop|server|web)|packages\/[\w-]+)\/src\/.+\.(?:tsx?|jsx?|css)$/u.test(
      path,
    )
  )
    return "protected";
  if (
    /\/(?:auth|security|migrations|i18n|secrets|permissions|release|updates|credentials|telemetry|updater|oauth)\/|(?:Authorization|Telemetry|Credential|Migrations|Secrets|Launcher|AutoUpdate|AuthSession|DeviceKey|McpGateway|AgentMcpServers)/iu.test(
      path,
    )
  )
    return "protected";
  return undefined;
}

export function projectText(text: string) {
  return text
    .replaceAll("@t3tools/", "@orbicient/")
    .replaceAll("T3 Code", "Orbicient Code")
    .replaceAll("T3ProjectFile", "OrbicientProjectFile")
    .replaceAll("t3ProjectFile", "orbicientProjectFile")
    .replaceAll("T3CODE_", "ORBICIENT_");
}

// This is a review filter, not a proof of what a program can send at runtime.
const network =
  /(?:https?|wss?):|\/\/[\w.-]+\.[a-z]{2,}|(?:^|["'`])(?:[\w-]+\.)+[a-z]{2,}(?=[:/"'`])|\b(?:fetch|WebSocket|EventSource|XMLHttpRequest|sendBeacon|createConnection|connect|listen|fetchJson|openExternal|download|request)\s*\(|\b(?:https?|net|tls|dgram|dns|undici|axios|HttpClient)\b/iu;
const sensitive =
  /telemetry|analytics|posthog|sentry|crashlytics|clerk|firebase|hostenrollment|managedrelay|pushnotification|koffi|keychain|keyring|config_dir|codex_home|homedir\s*\(|\.(?:claude|cursor|codex|gemini|kiro|opencode)\b|child_process|childprocess|spawn\s*\(|exec(?:file)?\s*\(|\beval\s*\(|process\.env|import\s*\(|require\s*\(/iu;

function changedLines(before: string, after: string) {
  const counts = new Map<string, number>();
  for (const line of before.split("\n")) counts.set(line, (counts.get(line) ?? 0) + 1);
  return after.split("\n").filter((line) => {
    const count = counts.get(line) ?? 0;
    if (count === 0) return true;
    counts.set(line, count - 1);
    return false;
  });
}

export function reviewReasons(path: string, before: string, after: string) {
  const lines = changedLines(before, after);
  const reasons = new Set<string>();
  for (const line of lines) {
    if (network.test(line) || /\b(?:\d{1,3}\.){3}\d{1,3}\b|\[[a-f\d:]+:[a-f\d:]+\]/iu.test(line))
      reasons.add("network");
    if (
      sensitive.test(line) ||
      /(?:^|\W)(?:fs|FileSystem|node:fs|readFile|writeFile|spawnSync|Bun|Deno)\b/u.test(line)
    )
      reasons.add("sensitive");
  }
  const result = findForbiddenHits({
    files: [{ path, text: lines.join("\n") }],
    rules: FORBIDDEN_RULES,
    allowed: [],
    pathCategories: PATH_CATEGORIES,
  });
  for (const hit of result.hits) reasons.add(hit.category);
  return [...reasons];
}

const git = Effect.fn("upstreamSync.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  input?: string,
  maxExit = 0,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", args, {
          cwd,
          stdin: input === undefined ? "ignore" : Stream.make(new TextEncoder().encode(input)),
        }),
      );
      const [stdout, stderr, exit] = yield* Effect.all(
        [
          Stream.runCollect(handle.stdout),
          Stream.mkString(Stream.decodeText(handle.stderr)),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (exit > maxExit || exit < 0)
        return yield* Effect.fail("git " + args[0] + " failed: " + stderr.trim());
      return { bytes: Buffer.concat(stdout), exit };
    }),
  );
});

const tree = Effect.fn("upstreamSync.tree")(function* (root: string, ref: string) {
  const output = yield* git(root, ["ls-tree", "-rz", ref]);
  const files = new Map<string, string>();
  for (const row of output.bytes.toString().split("\0")) {
    if (!row) continue;
    if (row.includes("\uFFFD"))
      return yield* Effect.fail("Cannot safely map a non-UTF-8 Git path.");
    const tab = row.indexOf("\t");
    const [mode, , hash] = row.slice(0, tab).split(" ");
    files.set(row.slice(tab + 1), mode === "100644" ? hash! : "unsupported:" + mode + ":" + hash);
  }
  return files;
});

const blobs = Effect.fn("upstreamSync.blobs")(function* (
  root: string,
  hashes: ReadonlyArray<string>,
) {
  const values = new Map<string, string>();
  if (hashes.length === 0) return values;
  const { bytes } = yield* git(root, ["cat-file", "--batch"], hashes.join("\n") + "\n");
  let offset = 0;
  for (const hash of hashes) {
    const newline = bytes.indexOf(10, offset);
    const header = bytes.toString("ascii", offset, newline).split(" ");
    const end = newline + 1 + Number(header[2]);
    if (header[0] !== hash || header[1] !== "blob" || bytes[end] !== 10)
      return yield* Effect.fail("Invalid git blob response");
    const data = bytes.subarray(newline + 1, end);
    const value = data.toString("utf8");
    if (!value.includes("\0") && !value.includes("\uFFFD")) values.set(hash, value);
    offset = end + 1;
  }
  return values;
});

export const prepareSync = Effect.fn("upstreamSync.prepare")(function* (
  root: string,
  from: string,
  ref: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolve = (name: string) =>
    git(root, ["rev-parse", "--verify", "--end-of-options", name + "^{commit}"]).pipe(
      Effect.map((r) => r.bytes.toString().trim()),
    );
  const head = yield* resolve("HEAD");
  const tip = yield* resolve(ref);
  const base = from
    ? yield* resolve(from)
    : (yield* git(root, ["merge-base", head, tip])).bytes.toString().trim();
  yield* git(root, ["merge-base", "--is-ancestor", base, tip]);
  const [old, local, incoming] = yield* Effect.all([
    tree(root, base),
    tree(root, head),
    tree(root, tip),
  ]);
  const changes = [...new Set([...old.keys(), ...incoming.keys()])].filter(
    (name) => old.get(name) !== incoming.get(name),
  );
  const output = yield* fs.makeTempDirectory({ prefix: "orbicient-review-" });
  const write = Effect.fn("upstreamSync.write")(function* (name: string, body: string) {
    const file = path.join(output, name);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, body);
  });
  for (const dir of ["before", "after"]) yield* fs.makeDirectory(path.join(output, dir));
  const rows: Array<{ path: string; status: string; reasons?: string[]; addresses?: string[] }> =
    [];
  const localNames = new Map([...local.keys()].map((name) => [name.toLowerCase(), name]));
  const targets = new Map<string, number>();
  for (const file of changes) {
    const target = toLocalPath(file).toLowerCase();
    targets.set(target, (targets.get(target) ?? 0) + 1);
  }
  for (let start = 0; start < changes.length; start += 60) {
    const batch = changes.slice(start, start + 60);
    const ids = batch.flatMap((file) =>
      classifyPath(file) ? [] : [old.get(file), local.get(toLocalPath(file)), incoming.get(file)],
    );
    const contents = yield* blobs(root, [
      ...new Set(ids.filter((id): id is string => !!id && !id.startsWith("unsupported:"))),
    ]);
    const results = yield* Effect.forEach(
      batch,
      Effect.fn("upstreamSync.file")(function* (file, index) {
        const target = toLocalPath(file);
        const row = (status: string) => ({ path: file, status });
        const skip = classifyPath(file);
        if (skip) return row(skip);
        const existing = localNames.get(target.toLowerCase());
        if (
          targets.get(target.toLowerCase()) !== 1 ||
          (existing !== undefined && existing !== target)
        )
          return row("collision");
        const was = old.get(file),
          now = local.get(target),
          next = incoming.get(file);
        if (!next) return row(now ? "deletion" : "unchanged");
        if (!now && was) return row("removed-locally");
        const a = was ? contents.get(was) : "",
          b = now ? contents.get(now) : "",
          c = contents.get(next);
        if (a === undefined || b === undefined || c === undefined) return row("non-text-or-mode");
        const projected = projectText(c);
        if (now && b === projected) return row("unchanged");
        if (!was && now) return row("added-both");
        const raw = reviewReasons(file, a, c).filter((reason) => reason !== "t3-name");
        const removed = reviewReasons(file, c, a).filter((reason) => reason !== "t3-name");
        if (removed.length) raw.push("removed sensitive lines");
        const addresses = [
          ...new Set(
            changedLines(a, c).flatMap((line) =>
              Array.from(line.matchAll(/(?:https?|wss?):\/\/([^/?#\s"'`]+)/giu), (m) =>
                m[1]!.split("@").at(-1)!,
              ),
            ),
          ),
        ];
        if (raw.length) return { ...row("review"), reasons: raw, addresses };
        const ancestor = projectText(a);
        let merged = projected;
        if (ancestor === merged) return row("unchanged");
        if (ancestor !== b) {
          const names = ["local", "base", "incoming"].map((s) => index + "-" + s);
          yield* Effect.forEach([b, ancestor, merged], (value, i) => write(names[i]!, value));
          const result = yield* git(
            output,
            ["merge-file", "--stdout", "--diff3", ...names],
            undefined,
            127,
          );
          yield* Effect.forEach(names, (name) => fs.remove(path.join(output, name)));
          if (result.exit !== 0) return row("conflict");
          merged = result.bytes.toString();
        }
        if (merged === b) return row("unchanged");
        const reasons = reviewReasons(target, b, merged);
        if (reasons.length) return { ...row("review"), reasons, addresses };
        if (now) yield* write("before/" + target, b);
        yield* write("after/" + target, merged);
        return row("candidate");
      }),
      { concurrency: 4 },
    );
    rows.push(...results);
  }
  const patch = yield* git(
    output,
    [
      "diff",
      "--no-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--",
      "before",
      "after",
    ],
    undefined,
    1,
  );
  yield* fs.writeFile(path.join(output, "review.patch"), patch.bytes);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  yield* write("report.json", (yield* encodeReport({ base, head, tip, counts, rows })) + "\n");
  return {
    output,
    base,
    head,
    tip,
    counts,
    blocked: rows.some((r) => !["excluded", "unchanged", "candidate"].includes(r.status)),
  };
});

const command = Command.make(
  "upstream-sync",
  {
    from: Flag.String("from").pipe(Flag.withDefault("")),
    ref: Flag.String("ref").pipe(Flag.withDefault("upstream/main")),
  },
  ({ from, ref }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const result = yield* prepareSync(
        yield* path.fromFileUrl(new URL("..", import.meta.url)),
        from,
        ref,
      );
      yield* Console.log(yield* encode(result));
      if (result.blocked) process.exitCode = 2;
    }),
).pipe(
  Command.withDescription(
    "Prepare a review patch from a fetched upstream revision without modifying the checkout. Exit 2 means manual review is required.",
  ),
);

if (import.meta.main)
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
