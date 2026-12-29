import {
  TurnItemId,
  NodeId,
  MessageId,
  ProviderThreadId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
} from "@t3tools/contracts/baseSchemas";
import {
  WORKSPACE_MISSING_ERROR_CODE,
  type OrchestrationV2RunStatus,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import {
  usageLimitBlockedRun,
  usageLimitNoticeResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { describe, expect, it } from "vite-plus/test";

import {
  autoUsage,
  benchmarkHistory,
  cachePaused,
  chooseTurnEffort,
  effortJudgePrompt,
  observeShadow,
  outputComparison,
  promptEfforts,
} from "../shadowEffort.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import {
  canResumeThread,
  deriveLatestThreadRun,
  deriveResumableRunId,
  deriveThreadActivityRun,
  deriveThreadRuntime,
  formatSelectedEffort,
  isBackgroundWorkStopPending,
  presentRunStop,
  threadRuntimeHasInterruptibleRun,
  deriveThreadPendingBackgroundTasks,
} from "./threadExecution.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

function request(
  id: string,
  status: OrchestrationV2RuntimeRequest["status"],
): OrchestrationV2RuntimeRequest {
  return {
    id: RuntimeRequestId.make(id),
    nodeId: NodeId.make(`node-${id}`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status,
    responseCapability: { type: "not_resumable", reason: "Session ended." },
    createdAt: now,
    resolvedAt: status === "pending" ? null : now,
  };
}

function run(id: string, ordinal: number, status: OrchestrationV2RunStatus) {
  return {
    id: RunId.make(id),
    threadId: v2Projection.thread.id,
    ordinal,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`message-${id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: status === "queued" ? null : now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

describe("local effort observations", () => {
  const task = {
    ...run("shadow", 1, "running"),
    modelSelection: {
      ...v2Projection.thread.modelSelection,
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    },
  };
  const prompt = {
    id: task.userMessageId,
    threadId: task.threadId,
    runId: task.id,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text: "What is a cache hit?",
    attachments: [],
    streaming: false,
    createdAt: now,
    updatedAt: now,
  } as const;
  const data = { ...v2Projection, runs: [task], messages: [prompt] };

  it("recognizes a late risk without copying the prompt into history or changing the selected effort", () => {
    const text = prompt.text.padEnd(2048) + "raise reasoning for the private migration";
    const input = { ...data, messages: [{ ...prompt, text }] };
    const observed = observeShadow([], input, 0);
    expect(observed).toMatchObject([{ selected: "xhigh", suggested: "xhigh", reason: "complex" }]);
    expect(JSON.stringify(observed)).not.toContain("cache hit");
    expect(JSON.stringify(observed)).not.toContain("private migration");
    expect(input.messages[0]?.text).toBe(text);
    expect(task.modelSelection.options[0]?.value).toBe("xhigh");
    expect(observeShadow(false, input, 0)).toBe(false);
    expect(observeShadow([], input, 1)).toEqual([]);
  });

  it("learns locally without leaking ratings across models or reducing critical work", () => {
    const observed = observeShadow([], data, 0);
    if (!observed || !observed[0]) throw new Error("Expected an observation");
    const model = {
      slug: task.modelSelection.model,
      name: "Primary",
      isCustom: false,
      supportsEffortUpdates: true,
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            type: "select",
            label: "Reasoning",
            options: ["low", "medium", "high", "xhigh"].map((id) => ({ id, label: id })),
          },
        ],
      },
    } as const;
    const input = {
      history: [{ ...observed[0], rating: "more" }],
      selection: task.modelSelection,
      models: [model, { ...model, slug: "quick" }],
      threadId: task.threadId,
      text: "What is a DNS record?",
      attached: false,
      quickModel: "quick",
    } as const;
    expect(chooseTurnEffort(input)).toEqual({ id: "reasoningEffort", value: "medium" });
    expect(
      chooseTurnEffort({ ...input, history: [{ ...input.history[0], instance: "unrelated" }] }),
    ).toEqual({ id: "reasoningEffort", value: "low", model: "quick" });
    expect(chooseTurnEffort({ ...input, text: "Review a production database migration" })).toEqual({
      id: "reasoningEffort",
      value: "xhigh",
    });
    expect(chooseTurnEffort({ ...input, text: "Go ahead" })).toMatchObject({ value: "xhigh" });
    expect(chooseTurnEffort({ ...input, text: "/review" })).toBeUndefined();
    expect(chooseTurnEffort({ ...input, attached: true })).toBeUndefined();
    expect(chooseTurnEffort({ ...input, text: input.text.padEnd(2049) })).toEqual(
      chooseTurnEffort(input),
    );
    const ambiguous = { ...input, history: [], text: "Turn the sidebar purple" };
    expect(effortJudgePrompt(ambiguous)).toBe(ambiguous.text);
    expect(chooseTurnEffort(ambiguous)).toEqual({ id: "reasoningEffort", value: "high" });
    expect(chooseTurnEffort(ambiguous, "work")).toMatchObject({ value: "high" });
    expect(chooseTurnEffort(ambiguous, "lookup")).toEqual({ id: "reasoningEffort", value: "low" });
    expect(effortJudgePrompt({ ...ambiguous, attached: true })).toBeUndefined();
    for (const text of [
      "/review",
      "x".repeat(601),
      "This <t3_context>",
      "That <assistant_citations>",
      "What is the checksum of batch 7?",
      "What if two requests arrive at once?",
    ]) {
      expect(effortJudgePrompt({ ...ambiguous, text })).toBeUndefined();
    }
    const reviewed = observeShadow(
      [],
      { ...data, messages: [{ ...prompt, text: ambiguous.text }] },
      0,
      undefined,
      new Map([[prompt.id, "work" as const]]),
    );
    expect(reviewed).toMatchObject([{ reason: "work", onDevice: true, suggested: "high" }]);
    expect(JSON.stringify(reviewed)).not.toContain(ambiguous.text);
    const quick = {
      ...task.modelSelection,
      model: "quick",
      options: [{ id: "reasoningEffort", value: "low" }],
    };
    const previousRun = {
      ...task,
      modelSelection: quick,
      autoEffort: {
        id: "reasoningEffort",
        manual: "xhigh",
        manualModel: model.slug,
        inherited: true,
      },
    } as const;
    const follow = { ...input, previousRun, selection: quick };
    const eligible = {
      ...input,
      models: [{ ...model, supportsEffortUpdates: true }],
      history: [],
      previousRun: {
        ...task,
        status: "completed",
        autoEffort: { id: "reasoningEffort", manual: "low" },
      },
    } as const;
    const brief = { id: "reasoningEffort", value: "low", singleTurn: true } as const;
    expect(chooseTurnEffort(eligible)).toEqual(brief);
    const manualChat = {
      ...eligible,
      previousRun: { ...task, status: "completed" as const },
      resume: true,
    };
    expect(chooseTurnEffort(manualChat)).toEqual({ ...brief, resume: true });
    const opus = {
      ...model,
      slug: "claude-opus-5-6",
      capabilities: {
        optionDescriptors: [
          {
            ...model.capabilities.optionDescriptors[0],
            id: "effort",
            options: ["default", "low", "medium", "high", "xhigh", "max"].map((id) => ({
              id,
              label: id,
            })),
          },
        ],
      },
    } as const;
    for (const value of ["max", "default", null]) {
      const selection = {
        ...task.modelSelection,
        model: opus.slug,
        options: value ? [{ id: "effort", value }] : [],
      };
      const claude = {
        ...manualChat,
        models: [opus],
        selection,
        previousRun: { ...manualChat.previousRun, modelSelection: selection },
      };
      expect(chooseTurnEffort(claude)).toEqual({ ...brief, id: "effort", resume: true });
      const work = chooseTurnEffort({ ...claude, text: "Implement a complex feature" });
      if (value === "max") {
        expect(work).toBeUndefined();
        const chat = { ...data, runs: [claude.previousRun] };
        const text = "Implement a complex feature";
        expect(observeShadow([], { ...chat, messages: [{ ...prompt, text }] }, 0)).toMatchObject([
          { selected: "max", suggested: null },
        ]);
      } else expect(work).toMatchObject({ value: "xhigh", upgrade: true });
    }
    const manualTurn = {
      ...manualChat,
      previousRun: {
        ...manualChat.previousRun,
        modelSelection: { ...task.modelSelection, options: [{ id: brief.id, value: "low" }] },
        autoEffort: { id: brief.id, manual: "high", overridden: "xhigh", inherited: true as const },
      },
    };
    expect(chooseTurnEffort(manualTurn)).toEqual(brief);
    expect(observeShadow([], { ...data, runs: [manualTurn.previousRun] }, 0)).toMatchObject([
      { selected: "low", manualOverride: true, suggested: "low" },
    ]);
    expect(chooseTurnEffort({ ...eligible, text: "Explain DNS caching" })).toEqual({
      ...brief,
      value: "medium",
    });
    for (const text of [
      "Why are some stars brighter than others?",
      "Explain how the two approaches differ. " + "Details about the project. ".repeat(100),
    ]) {
      expect(chooseTurnEffort({ ...manualChat, text })).toEqual({
        ...brief,
        value: "medium",
        resume: true,
      });
    }
    expect(
      chooseTurnEffort({
        ...manualChat,
        text: "Explain caching. " + "Background. ".repeat(200) + "Fix the race condition.",
      }),
    ).toBeUndefined();
    expect(chooseTurnEffort({ ...eligible, text: "Lower the effort" })).toEqual({
      ...brief,
      value: "high",
    });
    const miss = {
      ...observed[0],
      state: "completed",
      cache: { input: 9000, cached: 10, outcome: "low" },
    } as const;
    const misses = [miss, { ...miss, run: "earlier" }];
    expect(chooseTurnEffort({ ...eligible, history: [miss] })).toEqual(brief);
    expect(chooseTurnEffort({ ...eligible, history: misses })).toBeUndefined();
    expect(
      chooseTurnEffort({ ...eligible, history: [{ ...miss, cacheReset: true }, ...misses] }),
    ).toEqual(brief);
    expect(cachePaused(misses, "another", miss.model)).toBe(false);
    expect(cachePaused(misses, miss.instance!, "another")).toBe(false);
    const low = { ...eligible.selection, options: [{ id: brief.id, value: "low" }] };
    const fromLow = {
      ...eligible,
      previousRun: { ...eligible.previousRun, modelSelection: low },
      selection: low,
    };
    expect(
      chooseTurnEffort({ ...fromLow, text: "What if two requests arrive at once?" }, "lookup"),
    ).toMatchObject({ value: "xhigh", upgrade: true });
    expect(
      chooseTurnEffort({ ...fromLow, text: "What is the checksum of batch 7?" }),
    ).toMatchObject({ value: "high", upgrade: true });
    expect(chooseTurnEffort({ ...fromLow, text: ambiguous.text }, "complex")).toMatchObject({
      value: "high",
      upgrade: true,
    });
    for (const text of ["Go!", "Done, you can go ahead", "You can start", "Commit and push"]) {
      expect(effortJudgePrompt({ ...fromLow, text })).toBeUndefined();
      expect(chooseTurnEffort({ ...fromLow, text })).toMatchObject({ upgrade: true });
    }
    for (const text of ["Turn the sidebar purple", "Can you turn the sidebar purple?"]) {
      expect(chooseTurnEffort({ ...eligible, text }, "lookup")).toEqual({
        ...brief,
        value: "high",
      });
    }
    const unclear = { ...eligible, text: ambiguous.text };
    expect(chooseTurnEffort(unclear, "work")).toEqual({ ...brief, value: "high" });
    expect(chooseTurnEffort(unclear, "complex")).toBeUndefined();
    for (const status of ["running", "interrupted", "cancelled", "failed"] as const) {
      const previousRun = { ...eligible.previousRun, status };
      expect(chooseTurnEffort({ ...eligible, previousRun })).toEqual(brief);
    }
    const undone = { ...eligible.previousRun, status: "rolled_back" as const };
    expect(chooseTurnEffort({ ...eligible, previousRun: undone })).toBeUndefined();
    expect(chooseTurnEffort({ ...eligible, text: "Which one is active?" }, "lookup")).toEqual(
      brief,
    );
    expect(chooseTurnEffort({ ...eligible, text: "How many are left?" })).toEqual(brief);
    expect(chooseTurnEffort({ ...fromLow, text: "Explain DNS caching" })).toEqual({
      id: brief.id,
      value: "medium",
      upgrade: true,
    });
    for (const text of [
      "How does that work?",
      "Can you explain this?",
      "Explain how the two approaches differ. " + "Details about the project. ".repeat(100),
    ]) {
      expect(chooseTurnEffort({ ...fromLow, text })).toEqual({
        id: brief.id,
        value: "medium",
        upgrade: true,
      });
    }
    expect(chooseTurnEffort({ ...fromLow, text: "Why did it fail?" })).toMatchObject({
      value: "high",
      upgrade: true,
    });
    expect(
      chooseTurnEffort({ ...eligible, text: "What is a unit test? One sentence please." }),
    ).toEqual(brief);
    expect(chooseTurnEffort({ ...eligible, text: "Explain how it works" })).toEqual({
      ...brief,
      value: "medium",
    });
    expect(
      chooseTurnEffort({ ...fromLow, text: "Implement a complex feature", history: misses }),
    ).toMatchObject({ value: "xhigh", upgrade: true });
    expect(chooseTurnEffort({ ...eligible, history: input.history })).toEqual({
      ...brief,
      value: "medium",
    });
    expect(chooseTurnEffort({ ...eligible, text: "Give me a quick summary." })).toEqual(brief);
    expect(chooseTurnEffort({ ...eligible, text: "Can you summarize that?" })).toEqual(brief);
    const { supportsEffortUpdates: _, ...unverified } = model;
    expect(chooseTurnEffort({ ...eligible, models: [unverified] })).toBeUndefined();
    const generic = { ...input, history: [], models: [unverified, input.models[1]] };
    expect(chooseTurnEffort(generic)).toEqual({ id: brief.id, value: "low" });
    expect(
      chooseTurnEffort({ ...fromLow, models: [unverified], text: "Implement a complex feature" }),
    ).toEqual({
      id: brief.id,
      value: "xhigh",
      upgrade: true,
    });
    expect(
      chooseTurnEffort({ ...generic, models: [{ ...unverified, isCustom: true }] }),
    ).toBeUndefined();
    expect(chooseTurnEffort({ ...input, history: misses })).toBeUndefined();
    const medium = { ...low, options: [{ id: brief.id, value: "medium" }] };
    const fromMedium = {
      ...eligible,
      selection: medium,
      previousRun: {
        ...eligible.previousRun,
        modelSelection: medium,
        autoEffort: { id: brief.id, manual: "low", restoreExtraHigh: true },
      },
    } as const;
    expect(chooseTurnEffort(fromMedium)).toEqual(brief);
    for (const text of [
      "Turn the sidebar purple",
      "A deleted item comes back after sync",
      "Translate this Python module to Rust",
    ]) {
      expect(chooseTurnEffort({ ...fromMedium, text })).toMatchObject({
        upgrade: true,
        value: expect.stringMatching(/^(x)?high$/),
      });
    }
    expect(chooseTurnEffort({ ...fromMedium, text: "Implement a filter" })).toMatchObject({
      value: "xhigh",
      upgrade: true,
    });
    expect(chooseTurnEffort({ ...eligible, attached: true })).toBeUndefined();
    for (const text of [
      "What is the best way to solve this?",
      "What is DNS? Now implement it",
      "Go ahead",
      "Still failing",
      "Summarize the security risks",
    ]) {
      expect(chooseTurnEffort({ ...eligible, text })).toBeUndefined();
    }
    const afterBrief = {
      ...eligible,
      previousRun: {
        ...eligible.previousRun,
        modelSelection: { ...task.modelSelection, options: [{ id: brief.id, value: "low" }] },
        autoEffort: { id: brief.id, manual: "xhigh", singleTurn: true },
      },
    } as const;
    expect(chooseTurnEffort(afterBrief)).toEqual(brief);
    expect(chooseTurnEffort({ ...afterBrief, text: "Resume the implementation" })).toBeUndefined();
    expect(
      chooseTurnEffort({
        ...afterBrief,
        selection: { ...task.modelSelection, options: [{ id: brief.id, value: "high" }] },
      }),
    ).toBeUndefined();
    expect(chooseTurnEffort(follow)).toBeUndefined();
    expect(chooseTurnEffort({ ...follow, text: "The requirements ".repeat(190) })).toEqual(
      chooseTurnEffort({ ...follow, text: "The requirements" }),
    );
    const standard = {
      ...follow,
      previousRun: {
        ...previousRun,
        autoEffort: { ...previousRun.autoEffort, manual: "high" },
      },
    };
    expect(chooseTurnEffort({ ...standard, text: "Add filtering" })).toMatchObject({
      value: "high",
      model: model.slug,
      upgrade: true,
    });
    expect(chooseTurnEffort({ ...standard, text: "Implement a complex feature" })).toMatchObject({
      value: "xhigh",
      model: model.slug,
      upgrade: true,
    });
    expect(chooseTurnEffort({ ...input, text: "Add filtering" })).toMatchObject({ value: "xhigh" });
    for (const text of [
      "Implement a complex feature",
      "Go ahead",
      "Debug the issue",
      "Still broken, try again.",
      "Fix a race condition",
    ]) {
      expect(chooseTurnEffort({ ...follow, text })).toEqual({
        id: "reasoningEffort",
        value: "xhigh",
        model: model.slug,
        upgrade: true,
      });
    }
    expect(
      chooseTurnEffort({ ...follow, text: "Fix this", selection: task.modelSelection }),
    ).toBeUndefined();
    expect(chooseTurnEffort({ ...follow, text: "Fix this", history: false })).toBeUndefined();
    expect(chooseTurnEffort({ ...follow, text: "/review" })).toBeUndefined();
    expect(chooseTurnEffort({ ...follow, attached: true })).toMatchObject({
      upgrade: true,
      value: "xhigh",
    });
    expect(
      chooseTurnEffort({ ...follow, text: "Add filtering", models: [input.models[1]] }),
    ).toEqual({ id: "reasoningEffort", value: "xhigh", upgrade: true });
    expect(
      chooseTurnEffort({ ...input, models: [{ ...model, capabilities: null }] }),
    ).toBeUndefined();
    const control = model.capabilities.optionDescriptors[0];
    const limitedModel = (n: number) => ({
      ...model,
      capabilities: { optionDescriptors: [{ ...control, options: control.options.slice(0, n) }] },
    });
    expect(
      chooseTurnEffort({ ...input, models: [limitedModel(2), input.models[1]] }),
    ).toBeUndefined();
    expect(
      chooseTurnEffort({
        ...follow,
        text: "Implement a complex feature",
        models: [limitedModel(3), input.models[1]],
      }),
    ).toMatchObject({
      value: "high",
      model: model.slug,
      upgrade: true,
    });
    expect(
      chooseTurnEffort({
        ...input,
        models: [{ ...model, capabilities: { optionDescriptors: [{ ...control, role: "mode" }] } }],
      }),
    ).toBeUndefined();
    expect(
      chooseTurnEffort({
        ...input,
        models: [
          {
            ...model,
            capabilities: { optionDescriptors: [{ ...control, promptInjectedValues: ["medium"] }] },
          },
        ],
      }),
    ).toMatchObject({ value: "high" });
    expect(task.modelSelection.options).toEqual([{ id: "reasoningEffort", value: "xhigh" }]);
  });

  it("estimates only matched output, including changes that spend more", () => {
    const observed = observeShadow([], data, 0);
    if (!observed || !observed[0]) throw new Error("Expected an observation");
    const manual = (output: number) => ({
      ...observed[0]!,
      run: String(output),
      state: "completed" as const,
      usage: { input: 500, output, reasoning: 20 },
    });
    const exported = benchmarkHistory([
      manual(60),
      { ...manual(90), usage: { input: 500, cached: 450, output: 90 } },
    ]);
    expect(exported).toMatchObject([
      { chat: 1, newTokens: null },
      { chat: 1, newTokens: 140 },
    ]);
    expect(exported[0]).not.toHaveProperty("thread");
    expect(exported[0]).not.toHaveProperty("run");
    const auto = { ...manual(60), applied: "low" } as const;
    const history = [
      auto,
      manual(90),
      manual(110),
      { ...manual(130), instance: "other" },
      { ...manual(140), model: "other" },
      { ...manual(160), reason: "work" as const },
      { ...manual(170), selected: "medium" },
      { ...manual(180), usage: { input: 1001, output: 180 } },
      { ...manual(190), state: "failed" as const },
    ];
    expect(outputComparison(auto, history)).toBeUndefined();
    expect(outputComparison(auto, [...history, { ...manual(900), ordinal: 2 }])).toBeUndefined();
    const comparable = [...history, manual(1000)];
    expect(outputComparison(auto, comparable)).toEqual({ count: 3, median: 110, difference: 50 });
    expect(
      autoUsage([
        ...comparable,
        { ...manual(190), applied: "high" },
        { ...manual(210), applied: "low", manualModel: "other" },
        { ...manual(220), applied: "xhigh" },
      ]),
    ).toEqual({ auto: 4, changed: 3, matched: 2, difference: -30 });
  });

  it("keeps the original prediction on a retry and counts only the root agent, once", () => {
    const original = observeShadow([], data, 0);
    const attempt = {
      id: RunAttemptId.make("retry"),
      runId: task.id,
      attemptOrdinal: 1,
      rootNodeId: NodeId.make("main"),
      providerInstanceId: task.providerInstanceId,
      providerThreadId: ProviderThreadId.make("main"),
      providerTurnId: ProviderTurnId.make("turn"),
      reason: "initial",
      status: "completed",
      startedAt: now,
      completedAt: now,
    } as const;
    const main = {
      id: attempt.providerTurnId,
      providerThreadId: attempt.providerThreadId,
      nodeId: attempt.rootNodeId,
      runAttemptId: attempt.id,
      nativeTurnRef: null,
      ordinal: 1,
      status: "completed",
      startedAt: now,
      completedAt: now,
      turnTokenUsage: {
        usageStatus: "complete",
        usageScope: "main_agent",
        hasSubagents: true,
        inputTokens: 800000,
        cachedInputTokens: 799000,
        cacheCreationTokens: 800,
        outputTokens: 30,
        reasoningTokens: 20,
      },
    } as const;
    const result = {
      runs: [{ ...task, status: "failed", completedAt: now }],
      messages: [
        prompt,
        { ...prompt, id: MessageId.make("steer"), text: "Still broken, try again." },
      ],
      attempts: [attempt],
      providerTurns: [
        main,
        { ...main, id: ProviderTurnId.make("child"), nodeId: NodeId.make("child") },
      ],
    } as const;
    const next = {
      ...run("another", 2, "completed"),
      modelSelection: {
        ...task.modelSelection,
        options: [{ id: "reasoningEffort", value: "low" }],
      },
      completedAt: now,
    };
    const after = { ...attempt, id: RunAttemptId.make("second"), runId: next.id };
    const check = (cached: number, start = now, model = next.modelSelection.model) =>
      promptEfforts({
        runs: [
          { ...task, status: "completed", completedAt: now },
          { ...next, modelSelection: { ...next.modelSelection, model } },
        ],
        attempts: [attempt, after],
        providerTurns: [
          {
            ...main,
            turnTokenUsage: {
              ...main.turnTokenUsage,
              requestCache: {
                firstInputTokens: 8000,
                firstCachedInputTokens: 7990,
                lastInputTokens: 16000,
              },
            },
          },
          {
            ...main,
            id: ProviderTurnId.make("next"),
            runAttemptId: after.id,
            ordinal: 2,
            startedAt: start,
            turnTokenUsage: {
              ...main.turnTokenUsage,
              requestCache: {
                firstInputTokens: 40000,
                firstCachedInputTokens: cached,
                lastInputTokens: 52000,
              },
            },
          },
        ],
      })(next.id)?.cache;
    expect(check(0)).toEqual({ input: 40000, cached: 0, outcome: "low" });
    expect(check(15500)?.outcome).toBe("reused");
    expect(check(9000)?.outcome).toBeUndefined();
    expect(check(0, DateTime.add(now, { minutes: 10 }))?.outcome).toBeUndefined();
    expect(check(0, now, "another-model")?.outcome).toBe("changed");
    const finished = observeShadow(original, result, 1);
    expect(finished).toMatchObject([
      {
        state: "failed",
        response: "retry",
        suggested: "low",
        usage: { input: 800000, cached: 799000, written: 800, output: 30, reasoning: 20 },
      },
    ]);
    expect(observeShadow(finished, result, 1)).toBe(finished);
    const byPrompt = promptEfforts({
      ...result,
      runs: [
        {
          ...task,
          status: "completed",
          modelSelection: {
            ...task.modelSelection,
            options: [{ id: "reasoningEffort", value: "medium" }],
          },
          autoEffort: { id: "reasoningEffort", manual: "xhigh" },
        },
      ],
      providerTurns: [{ ...main, model: "reported" }],
    });
    expect(byPrompt(task.id)).toMatchObject({
      applied: "medium",
      selected: "xhigh",
      reportedModel: "reported",
      usage: { output: 30, reasoning: 20 },
    });
    const steered = {
      ...result,
      runs: [
        { ...result.runs[0], userMessageId: result.messages[1].id },
        {
          ...run("queued-steer", 2, "cancelled"),
          userMessageId: result.messages[1].id,
          steerWhenReadyRunId: task.id,
        },
      ],
    };
    expect(observeShadow(original, steered, 1)).toEqual(finished);
    expect(
      promptEfforts({ ...result, providerTurns: [{ ...main, promptDropped: true }] })(task.id)
        ?.usage,
    ).toBeUndefined();
  });
});

describe("thread execution presentation", () => {
  it("derives the current root failure without inheriting errors from children or previous runs", () => {
    const failed = { ...run("limited", 1, "failed"), rootNodeId: NodeId.make("root") };
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed], turnItems: [item] };
    expect(deriveThreadRuntime(projection)).toMatchObject({
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
      lastErrorSource: "limit-error@2026-07-28T10:00:00.000Z",
    });
    // A retried run fails again through the same item, so only its failure time tells it apart.
    const later = DateTime.makeUnsafe("2026-07-28T10:05:00.000Z");
    const source = (input: Partial<Parameters<typeof deriveThreadRuntime>[0]>) =>
      deriveThreadRuntime({ ...projection, ...input })?.lastErrorSource;
    expect(source({ turnItems: [{ ...item, completedAt: later, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:05:00.000Z",
    );
    expect(source({ turnItems: [{ ...item, updatedAt: later }] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    const session = (lastError: string) => ({
      id: ProviderSessionId.make("failed-session"),
      driver: ProviderDriverKind.make("pi"),
      providerInstanceId: v2Projection.thread.providerInstanceId,
      status: "error" as const,
      cwd: "/repo",
      model: null,
      capabilities: {} as never,
      createdAt: now,
      updatedAt: later,
      lastError,
    });
    // A session that repeats the failure keeps its source, whatever the session's own updates.
    expect(source({ providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    // Otherwise a session error belongs to the latest ended run, kept while a newer run starts.
    const ended = { ...failed, completedAt: now };
    const starting = [ended, run("next", 2, "starting")];
    expect(source({ runs: [ended], providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Session failed")] })).toBe(
      "limited@2026-07-28T10:00:00.000Z",
    );
    expect(source({ runs: starting, providerSessions: [session("Plan limit reached")] })).toBe(
      "limit-error@2026-07-28T10:00:00.000Z",
    );
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    expect(
      deriveThreadRuntime({
        ...projection,
        turnItems: [{ ...item, nodeId: NodeId.make("child") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({
        ...projection,
        runs: [{ ...failed, rootNodeId: NodeId.make("new-root") }],
      }),
    ).toMatchObject({ lastError: null, lastErrorClass: null });
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, run("new", 2, "running")] }),
    ).toMatchObject({ status: "running", lastError: null, lastErrorClass: null });
  });

  it.each([
    {
      name: "a provider without native resume",
      nativeResume: false,
      delivered: true,
      resumes: false,
    },
    { name: "an undelivered message", nativeResume: false, delivered: false, resumes: true },
    { name: "a provider with native resume", nativeResume: true, delivered: true, resumes: true },
    {
      name: "a session from an older server",
      nativeResume: undefined,
      delivered: true,
      resumes: true,
    },
  ])("offers to resume an interrupted run on $name", ({ nativeResume, delivered, resumes }) => {
    const providerThreadId = ProviderThreadId.make("stopped-thread");
    const sessionId = ProviderSessionId.make("stopped-session");
    const attemptId = RunAttemptId.make("stopped-attempt");
    const stopped = { ...run("stopped", 1, "interrupted"), providerThreadId };
    const projection = {
      ...v2Projection,
      runs: [stopped],
      attempts: [{ id: attemptId, runId: stopped.id, attemptOrdinal: 1, reason: "initial" }],
      providerTurns: delivered ? [{ runAttemptId: attemptId }] : [],
      providerThreads: [{ id: providerThreadId, providerSessionId: sessionId }],
      providerSessions: [
        { id: sessionId, capabilities: { turns: { supportsNativeResume: nativeResume } } },
      ],
    } as unknown as typeof v2Projection;
    expect(deriveResumableRunId(projection, null)).toBe(resumes ? stopped.id : null);
  });

  it("keeps a subscription limit visible while later messages stay queued", () => {
    const failed = {
      ...run("limited", 1, "failed"),
      rootNodeId: NodeId.make("root"),
      completedAt: now,
    };
    const queued = run("queued", 2, "queued");
    const item = {
      id: TurnItemId.make("limit-error"),
      threadId: v2Projection.thread.id,
      runId: failed.id,
      nodeId: failed.rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      type: "error" as const,
      status: "failed" as const,
      title: "Usage limit reached",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      failure: {
        class: "usage_limit" as const,
        message: "Plan limit reached",
        code: "usageLimitExceeded",
        retryable: null,
      },
    };
    const projection = { ...v2Projection, runs: [failed, queued], turnItems: [item] };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(failed.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "failed",
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit",
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(failed.id);
    const cancelledQueued = {
      ...run("cancelled-queued", 3, "cancelled"),
      startedAt: null,
      completedAt: now,
    };
    expect(
      usageLimitBlockedRun([failed, queued, cancelledQueued], projection.turnItems, null)?.id,
    ).toBe(failed.id);
    expect(
      deriveThreadRuntime({ ...projection, runs: [failed, queued, cancelledQueued] }),
    ).toMatchObject({ status: "failed", lastErrorClass: "usage_limit" });
    const providerError = {
      ...projection,
      turnItems: [{ ...item, failure: { ...item.failure, class: "provider_error" as const } }],
    };
    expect(deriveThreadRuntime(providerError)).toMatchObject({
      status: "queued",
      lastErrorClass: null,
    });
    expect(deriveResumableRunId(providerError, deriveThreadRuntime(providerError))).toBeNull();
    const workspaceMissing = {
      ...projection,
      turnItems: [
        {
          ...item,
          failure: {
            ...item.failure,
            class: "provider_error" as const,
            code: WORKSPACE_MISSING_ERROR_CODE,
          },
        },
      ],
    };
    expect(deriveResumableRunId(workspaceMissing, deriveThreadRuntime(workspaceMissing))).toBe(
      failed.id,
    );
  });

  it("keeps live activity attached to an executing run when a newer run is queued", () => {
    const runningRun = run("run-running", 1, "running");
    const queuedRun = run("run-queued", 2, "queued");
    const projection = { ...v2Projection, runs: [queuedRun, runningRun], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(queuedRun.id);
    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: runningRun.id,
      status: "running",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "running",
      activeRunId: runningRun.id,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(true);
  });

  it("marks an open run whose provider turn already ended", () => {
    const attemptId = RunAttemptId.make("attempt-open");
    const openRun = { ...run("run-open", 1, "running"), activeAttemptId: attemptId };
    const providerTurn = (status: "running" | "failed") => ({
      id: ProviderTurnId.make("provider-turn-open"),
      providerThreadId: ProviderThreadId.make("provider-thread-open"),
      nodeId: NodeId.make("node-open"),
      runAttemptId: attemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status,
      startedAt: now,
      completedAt: status === "running" ? null : now,
    });
    const projection = (status: "running" | "failed") => ({
      ...v2Projection,
      runs: [openRun],
      providerTurns: [providerTurn(status)],
      updatedAt: now,
    });

    expect(deriveThreadActivityRun(projection("running"))?.turnEnded).toBeUndefined();
    expect(deriveThreadActivityRun(projection("failed"))).toMatchObject({
      status: "running",
      turnEnded: true,
    });
  });

  it("presents a held queue as the stopped run instead of queued work", () => {
    const interrupted = { ...run("run-interrupted", 1, "interrupted"), completedAt: now };
    const held = { ...run("run-held", 2, "queued"), queueHeld: true };
    const projection = { ...v2Projection, runs: [interrupted, held], updatedAt: now };

    expect(deriveLatestThreadRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadActivityRun(projection)?.runId).toBe(interrupted.id);
    expect(deriveThreadRuntime(projection)).toMatchObject({
      status: "interrupted",
      activeRunId: null,
    });
    expect(deriveResumableRunId(projection, deriveThreadRuntime(projection))).toBe(interrupted.id);

    const resumed = { ...projection, runs: [interrupted, { ...held, queueHeld: false }] };
    expect(deriveThreadRuntime(resumed)).toMatchObject({ status: "queued" });

    const onlyHeld = {
      ...projection,
      runs: [held],
      thread: { ...projection.thread, activeProviderThreadId: null },
    };
    expect(deriveLatestThreadRun(onlyHeld)).toBeNull();
    expect(deriveThreadRuntime(onlyHeld)).toBeNull();
  });

  it.each([
    { name: "no requests", requests: [], runId: "run-stopped", held: false, expected: true },
    {
      name: "a pending request",
      requests: [request("approval", "pending")],
      runId: "run-stopped",
      held: false,
      expected: false,
    },
    {
      name: "only a resolved request",
      requests: [request("approval", "resolved")],
      runId: "run-stopped",
      held: false,
      expected: true,
    },
    {
      name: "a held queue with no run to continue",
      requests: [request("approval", "pending")],
      runId: null,
      held: true,
      expected: true,
    },
  ])("decides whether Resume can start with $name", ({ requests, runId, held, expected }) => {
    expect(
      canResumeThread(
        { runtimeRequests: requests },
        runId === null ? null : RunId.make(runId),
        held,
      ),
    ).toBe(expected);
  });

  it("does not expose a queued-only run as interruptible", () => {
    const queuedRun = run("run-queued", 1, "queued");
    const projection = { ...v2Projection, runs: [queuedRun], updatedAt: now };

    expect(deriveThreadActivityRun(projection)).toMatchObject({
      runId: queuedRun.id,
      status: "queued",
    });

    const runtime = deriveThreadRuntime(projection);
    expect(runtime).toMatchObject({
      status: "queued",
      activeRunId: null,
    });
    expect(threadRuntimeHasInterruptibleRun(runtime)).toBe(false);
  });

  it("names a starting provider by its instance display name, falling back to the driver label", () => {
    const startingRun = run("run-starting", 1, "starting");
    const projection = { ...v2Projection, runs: [startingRun], updatedAt: now };
    const instanceId = startingRun.providerInstanceId;
    const driver = ProviderDriverKind.make("acpRegistry");

    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: "OMP" }])
        ?.providerStartingLabel,
    ).toBe("Starting OMP");
    expect(
      deriveThreadActivityRun(projection, [{ instanceId, driver, displayName: undefined }])
        ?.providerStartingLabel,
    ).toBe("Starting ACP Registry");
  });
});

describe("formatSelectedEffort", () => {
  const selection = (id: string, value: string) => ({
    instanceId: ProviderInstanceId.make("pi"),
    model: "pi-model",
    options: [{ id, value }],
  });

  it("shows the picker's label for an explicit effort and keeps unknown values", () => {
    const descriptors = [
      {
        id: "effort",
        label: "Effort",
        type: "select" as const,
        options: [{ id: "xhigh", label: "Extra High" }],
      },
    ];
    expect(formatSelectedEffort(selection("effort", "xhigh"), descriptors)).toBe("Extra High");
    expect(formatSelectedEffort(selection("effort", "legacy"), descriptors)).toBe("legacy");
    expect(formatSelectedEffort(selection("thinking", "high"))).toBe("high");
  });
});

describe("presentRunStop", () => {
  const signal = (type: "run_interrupt_request" | "run_interrupt_result", runId: RunId) => ({
    id: TurnItemId.make(`${type}:${runId}`),
    threadId: v2Projection.thread.id,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: type === "run_interrupt_result" ? ("interrupted" as const) : ("completed" as const),
    title: "Interrupt",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type,
    message: "Stopped by user",
  });
  const running = run("run-stopping", 1, "running");
  const request = signal("run_interrupt_request", running.id);

  it.each([
    {
      name: "a Stop the agent is winding down",
      runs: [running],
      turnItems: [request],
      state: "stopping",
    },
    {
      name: "a Stop the provider never confirmed",
      runs: [running],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
    {
      name: "a Stop that ended the run",
      runs: [running],
      turnItems: [request, signal("run_interrupt_result", running.id)],
      state: null,
    },
    {
      name: "a settled run's background work still stopping",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [request],
      state: null,
    },
    {
      name: "a settled run whose background work ignored Stop",
      runs: [{ ...running, status: "completed" as const, completedAt: now }],
      turnItems: [{ ...request, unresponsiveAt: now }],
      state: "unresponsive",
    },
  ])("presents $name", ({ runs, turnItems, state }) => {
    expect(presentRunStop({ runs, turnItems })?.state ?? null).toBe(state);
  });
});

describe("isBackgroundWorkStopPending", () => {
  const sent = { threadKey: "env:thread", taskIds: ["dev-server"], retryAt: null };
  const accepted = { ...sent, retryAt: 10_000 };

  it("ends once the stopped tasks leave, even if new work starts", () => {
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [], false)).toBe(false);
    expect(isBackgroundWorkStopPending(accepted, "env:thread", [{ taskId: "next" }], false)).toBe(
      false,
    );
  });
});

describe("deriveThreadPendingBackgroundTasks", () => {
  const providerInstanceId = v2Projection.thread.providerInstanceId;
  const runOf = (ordinal: number, status: string) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
  });
  const itemOf = (ordinal: number, type: string, nativeId: string, input: string) => ({
    id: TurnItemId.make(`item-${nativeId}`),
    type,
    status: "running",
    title: null,
    runId: RunId.make(`run-${ordinal}`),
    nativeItemRef: { nativeId },
    input,
  });
  const projection = (overrides: object) =>
    ({ ...v2Projection, ...overrides }) as unknown as typeof v2Projection;

  it("uses the shell's full roster when older subagent rows are outside loaded history", () => {
    const pendingBackgroundTasks = [
      { taskId: "older-child-1", kind: "subagent" },
      { taskId: "older-child-2", kind: "subagent" },
      { taskId: "recent-child", kind: "subagent" },
      { taskId: "shell-1", kind: "command", awaited: true },
    ] as const;
    const detail = projection({
      runs: [runOf(3, "completed")],
      turnItems: [itemOf(3, "subagent", "recent-child", "")],
    });

    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks, runtime: null }),
    ).toEqual(pendingBackgroundTasks);
    expect(
      deriveThreadPendingBackgroundTasks(detail, { pendingBackgroundTasks: [], runtime: null }),
    ).toEqual([]);
  });

  it.each(["queued", "preparing", "running"] as const)(
    "keeps an earlier run's background shell while a %s follow-up run has a foreground command",
    (followUpStatus) => {
      expect(
        deriveThreadPendingBackgroundTasks(
          projection({
            runs: [runOf(1, "completed"), runOf(2, followUpStatus)],
            turnItems: [
              itemOf(1, "command_execution", "shell-1", "sleep 600"),
              itemOf(2, "command_execution", "shell-2", "sleep 15"),
            ],
          }),
          {
            pendingBackgroundTasks: [],
            runtime: {
              status: followUpStatus,
              activeRunId: followUpStatus === "queued" ? null : RunId.make("run-2"),
              providerInstanceId,
              providerName: null,
              lastError: null,
              updatedAt: DateTime.formatIso(now),
            },
          },
        ),
      ).toEqual([{ taskId: "shell-1", runId: "run-1", description: "sleep 600", kind: "command" }]);
    },
  );

  it("does not list a live run's child from the provider roster as background", () => {
    // The roster is not run-tied; Muse keys it by the child session id its rows carry.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [
                { taskId: "child-session-1", kind: "subagent" },
                { taskId: "child-session-2", kind: "subagent" },
              ],
            },
          ],
          turnItems: [
            { ...itemOf(1, "subagent", "child-session-1", ""), prompt: "child 1" },
            { ...itemOf(2, "subagent", "child-session-2", ""), prompt: "child 2" },
          ],
        }),
      ),
    ).toEqual([{ taskId: "child-session-1", kind: "subagent", providerInstanceId }]);
  });

  it("keeps an earlier run's roster-only monitor while a follow-up run executes", () => {
    // Claude completes the Monitor launch row on success; only the roster tracks the task.
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "completed"), runOf(2, "running")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "b1htjkjev", kind: "monitor" }],
            },
          ],
          turnItems: [
            { ...itemOf(1, "dynamic_tool", "toolu-monitor", ""), status: "completed" },
            itemOf(2, "command_execution", "shell-2", "sleep 15"),
          ],
        }),
      ),
    ).toEqual([{ taskId: "b1htjkjev", kind: "monitor" }]);
  });

  it("keeps the provider roster while a follow-up run only waits in the queue", () => {
    expect(
      deriveThreadPendingBackgroundTasks(
        projection({
          runs: [runOf(1, "waiting"), runOf(2, "queued")],
          providerThreads: [
            {
              id: "provider-thread-1",
              providerInstanceId,
              pendingBackgroundTasks: [{ taskId: "task-1", kind: "background_task" }],
            },
          ],
        }),
      ),
    ).toEqual([{ taskId: "task-1", kind: "background_task" }]);
  });
});

describe("usageLimitNoticeResetAt", () => {
  const runId = RunId.make("limited-run");
  const stoppedAt = "2026-07-28T10:00:00.000Z";
  const retryAt = "2026-07-28T10:02:00.000Z";
  const expired = "2026-07-28T09:00:00.000Z";
  const later = "2026-07-28T11:00:00.000Z";
  const recovery = { runId, resetAt: retryAt, autoResume: true, snooze: false };
  const cancelled = { ...recovery, autoResume: false };
  const snoozed = { ...cancelled, snooze: true };
  const otherRun = { ...recovery, runId: RunId.make("earlier-run") };
  it.each([
    ["the provider's later reset", later, recovery, null, stoppedAt, later],
    [
      "a retry armed for the run when the provider gave no reset",
      null,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    [
      "a retry armed for the run over an expired reset",
      expired,
      recovery,
      null,
      stoppedAt,
      retryAt,
    ],
    ["a retry the recovery's pending snooze holds", null, snoozed, retryAt, stoppedAt, retryAt],
    [
      "the expired reset when the recovery is for another run",
      expired,
      otherRun,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing when the recovery's own reset has expired",
      null,
      { ...recovery, resetAt: expired },
      null,
      stoppedAt,
      null,
    ],
    [
      "the expired reset after auto-resume is cancelled",
      expired,
      cancelled,
      null,
      stoppedAt,
      expired,
    ],
    [
      "nothing after Stop holds the retry without auto-resume",
      null,
      cancelled,
      null,
      stoppedAt,
      null,
    ],
    ["nothing once the recovery's snooze has passed", null, snoozed, retryAt, retryAt, null],
  ] as const)("offers %s", (_label, resetAt, limitRecovery, snoozedUntil, now, expected) => {
    expect(
      usageLimitNoticeResetAt({
        runId,
        resetAt,
        stoppedAtMs: Date.parse(stoppedAt),
        recovery: limitRecovery,
        snoozedUntilMs: snoozedUntil === null ? null : Date.parse(snoozedUntil),
        nowMs: Date.parse(now),
      }),
    ).toBe(expected);
  });
});
