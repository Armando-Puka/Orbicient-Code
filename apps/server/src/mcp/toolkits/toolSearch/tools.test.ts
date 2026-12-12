import { expect, it } from "@effect/vitest";

import { ToolSearchToolkit } from "./tools.ts";

it("tool_search points agents at tool names they can call", () => {
  const description = ToolSearchToolkit.tools.tool_search.description;
  expect(description).toContain("threads (orbicient_thread_*), projects (orbicient_project_*)");
  expect(description).not.toMatch(/\bt3_[a-z]/);
});
