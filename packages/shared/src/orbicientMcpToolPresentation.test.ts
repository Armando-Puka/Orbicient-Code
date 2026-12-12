import { describe, expect, it } from "vite-plus/test";

import {
  ORBICIENT_MCP_TOOL_NAMES,
  resolveOrbicientMcpSummaryAction,
  resolveOrbicientMcpToolId,
  resolveOrbicientMcpToolDefinition,
  resolveOrbicientMcpToolPresentation,
} from "./orbicientMcpToolPresentation.ts";

describe("resolveOrbicientMcpToolPresentation", () => {
  it("recognizes every T3 tool across provider prefixes and completion suffixes", () => {
    for (const tool of ORBICIENT_MCP_TOOL_NAMES) {
      const presentation = resolveOrbicientMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__t3-code__",
        "mcp__t3_code__",
        "mcp__t3code__",
        "T3-code.",
        "t3code.",
        "t3-code-direct.",
        "mcp__t3_code_direct__",
        "t3_code/",
        "t3code:",
        "mcp_t3-code_",
        "T3 Code ",
        "t3-code · ",
      ]) {
        expect(resolveOrbicientMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveOrbicientMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveOrbicientMcpToolPresentation("t3-code-thread_opencode2-adapter_delegate_task")
        ?.displayName,
    ).toBe("Delegate a child task");
    expect(
      resolveOrbicientMcpToolPresentation("t3-code-thread_opencode2-adapter_not_a_tool"),
    ).toBeNull();
  });
});

describe("resolveOrbicientMcpToolDefinition", () => {
  it("labels an action tool call as the action it ran", () => {
    expect(
      resolveOrbicientMcpToolDefinition("mcp__t3-code__preview_act", { action: "type" })?.labels,
    ).toEqual(resolveOrbicientMcpToolDefinition("preview_type")?.labels);
    expect(
      resolveOrbicientMcpToolDefinition("orbicient_thread_transfer", { action: "fork" })
        ?.displayName,
    ).toBe(resolveOrbicientMcpToolDefinition("orbicient_thread_fork")?.displayName);
    expect(resolveOrbicientMcpToolDefinition("preview_act", { action: "unknown" })?.labels[2]).toBe(
      "Used",
    );
  });
});

describe("resolveOrbicientMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(resolveOrbicientMcpSummaryAction("mcp__t3-code__t3_queue", { action: "list" })).toBe(
      "queue-list",
    );
    expect(resolveOrbicientMcpSummaryAction("orbicient_queue", { action: "edit" })).toBe(
      "queue-edit",
    );
    expect(
      resolveOrbicientMcpSummaryAction("orbicient_thread_transfer", { action: "status" }),
    ).toBe("thread-transfers");
    expect(resolveOrbicientMcpSummaryAction("orbicient_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveOrbicientMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveOrbicientMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});

describe("old and new tool names", () => {
  it("labels old t3_* calls on every old server form the same as their orbicient_* names", () => {
    for (const suffix of ["thread_read", "environment_preferences_update", "queue"]) {
      const forms = [
        `mcp__t3-code__t3_${suffix}`,
        `mcp__t3_code__t3_${suffix}`,
        `t3-code.t3_${suffix}`,
        `t3-code-direct.t3_${suffix}`,
        `t3-code-0123456789abcdef_t3_${suffix}`,
        `t3_${suffix}`,
        `t3-code · t3_${suffix}`,
        `mcp__orbicient__orbicient_${suffix}`,
        `mcp__orbicient_direct__orbicient_${suffix}`,
        `orbicient.orbicient_${suffix}`,
        `orbicient-direct.orbicient_${suffix}`,
        `orbicient-0123456789ab_orbicient_${suffix}`,
        `orbicient_${suffix}`,
        `orbicient · orbicient_${suffix}`,
      ];
      const ids = forms.map((form) => resolveOrbicientMcpToolId(form));
      expect(
        ids.every((id) => id !== null && id === ids[0]),
        JSON.stringify(ids),
      ).toBe(true);
      const definitions = forms.map((form) => resolveOrbicientMcpToolDefinition(form));
      for (const definition of definitions) expect(definition).toEqual(definitions[0]);
    }
    for (const form of ["mcp__orbicient__delegate_task", "orbicient-0123456789ab_delegate_task"]) {
      expect(resolveOrbicientMcpToolId(form)).toBe("delegate_task");
    }
    expect(resolveOrbicientMcpToolId("mcp__other__orbicient_thread_read")).toBeNull();
  });
});
