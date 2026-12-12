import { EnvironmentId, type ProjectReadFileResult } from "@orbicient/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

const projectFile = vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    query: Atom.make<AsyncResult.AsyncResult<ProjectReadFileResult, never>>(AsyncResult.initial()),
  };
});

vi.mock("~/state/projects", async () => {
  const { Atom } = await import("effect/reactivity");
  const { query } = await projectFile;
  const optimistic = Atom.make<{ data: ProjectReadFileResult } | null>(null);
  return {
    projectEnvironment: {
      readFile: () => query,
      optimisticFile: () => optimistic,
    },
  };
});

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { peekOrbicientProjectFile, readOrbicientProjectFile } from "./orbicientProjectFileDefaults";

const environmentId = EnvironmentId.make("environment-1");

function orbicientJson(contents: string): ProjectReadFileResult {
  return { relativePath: "t3.json", contents, byteLength: contents.length, truncated: false };
}

describe("peekOrbicientProjectFile", () => {
  it.each([
    [
      "after a read",
      AsyncResult.success(orbicientJson('{"defaultThreadEnvMode":"local"}')),
      { defaultThreadEnvMode: "local" },
    ],
    [
      "while a refresh is in flight",
      AsyncResult.waiting(AsyncResult.success(orbicientJson('{"defaultThreadEnvMode":"local"}'))),
      undefined,
    ],
  ])("returns the cached file %s", async (_, result, expected) => {
    appAtomRegistry.set((await projectFile).query, result);
    expect(peekOrbicientProjectFile(environmentId, "/repo")).toEqual(expected);
  });
});

describe("readOrbicientProjectFile", () => {
  const cached = orbicientJson('{"defaultThreadEnvMode":"worktree"}');

  it.each([
    [
      "takes a refresh that finds no file",
      AsyncResult.success({ ...cached, contents: "", exists: false }),
      null,
    ],
    [
      "keeps the last file when a refresh fails",
      AsyncResult.failure<ProjectReadFileResult, never>(Cause.die("read failed"), {
        previousSuccess: Option.some(AsyncResult.success(cached)),
      }),
      { defaultThreadEnvMode: "worktree" },
    ],
  ])("%s", async (_, settled, expected) => {
    const { query } = await projectFile;
    appAtomRegistry.set(query, AsyncResult.waiting(AsyncResult.success(cached)));
    const read = readOrbicientProjectFile(environmentId, "/repo");
    appAtomRegistry.set(query, settled);
    await expect(read).resolves.toEqual(expected);
  });

  it("keeps the last file when a refresh never answers", async () => {
    vi.useFakeTimers();
    try {
      appAtomRegistry.set(
        (await projectFile).query,
        AsyncResult.waiting(AsyncResult.success(cached)),
      );
      const read = readOrbicientProjectFile(environmentId, "/repo");
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(read).resolves.toEqual({ defaultThreadEnvMode: "worktree" });
    } finally {
      vi.useRealTimers();
    }
  });
});
