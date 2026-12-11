import { describe, expect, it } from "vite-plus/test";

import { resolveOrbicientMcpToolDefinition } from "@orbicient/shared/orbicientMcpToolPresentation";

import { orbicientToolSentence } from "./orbicientToolSentences.ts";

describe("orbicientToolSentence", () => {
  it.each(["create_threads", "orbicient_thread_list", "orbicient_thread_update"])(
    "has a whole sentence for %s's labels",
    (toolName) => {
      const labels = resolveOrbicientMcpToolDefinition(toolName)?.labels ?? [];
      expect(orbicientToolSentence(labels)).toBeDefined();
    },
  );
});
