import { describe, expect, it } from "vite-plus/test";

import { SHOWCASE_PROJECTS } from "../../../../../scripts/mobile-showcase-environment.ts";
import { SHOWCASE_PENDING_TASK_DEFINITIONS } from "./showcasePendingTasks.ts";

describe("SHOWCASE_PENDING_TASK_DEFINITIONS", () => {
  it("queues every pending task on a project the showcase fixture seeds", () => {
    const seeded = SHOWCASE_PROJECTS.map((project) => project.id);
    for (const task of SHOWCASE_PENDING_TASK_DEFINITIONS) {
      expect(seeded).toContain(task.projectId);
    }
  });
});
