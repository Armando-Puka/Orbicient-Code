import { describe, expect, it } from "vite-plus/test";

import { projectScriptRuntimeEnv } from "./projectScripts.ts";

describe("projectScriptRuntimeEnv", () => {
  it("gives project scripts Orbicient's variable names and the old ones", () => {
    expect(projectScriptRuntimeEnv({ project: { cwd: "/repo" }, worktreePath: "/tree" })).toEqual({
      ORBICIENT_PROJECT_ROOT: "/repo",
      ORBICIENT_WORKTREE_PATH: "/tree",
      T3CODE_PROJECT_ROOT: "/repo",
      T3CODE_WORKTREE_PATH: "/tree",
    });
    expect(projectScriptRuntimeEnv({ project: { cwd: "/repo" } })).toEqual({
      ORBICIENT_PROJECT_ROOT: "/repo",
      T3CODE_PROJECT_ROOT: "/repo",
    });
  });
});
