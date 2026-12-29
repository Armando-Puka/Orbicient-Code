import { assert, describe, it } from "@effect/vitest";
import { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderAdapterProtocolError } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

describe("Spec: Selection Restart & Account Switches", () => {
  const primaryId = ProviderInstanceId.make("codex_primary");
  const shadowId = ProviderInstanceId.make("codex_shadow");
  const modelA = { instanceId: primaryId, model: "restart-model-a" };
  const modelB = { instanceId: primaryId, model: "restart-model-b" };

  it.effect(
    "raises Auto for harder work at a turn boundary, preserves the queue and respects a manual pick",
    () => {
      const manual = {
        ...modelA,
        options: [
          { id: "reasoningEffort", value: "xhigh" },
          { id: "fastMode", value: false },
        ],
      };
      const t = Thread.ref("auto-effort");
      const opening = {
        ...modelB,
        options: [
          { id: "fastMode", value: false },
          { id: "reasoningEffort", value: "low" },
        ],
      };
      const story = Story.make({
        name: "auto-effort",
        defaultModel: manual,
        providers: { codex_primary: { driver: "codex" } },
      });
      return story(
        Story.when(Thread.create(t)),
        Story.when(
          Thread.send(t, "first", {
            modelSelection: manual,
            turnEffort: { id: "reasoningEffort", value: "low", model: modelB.model },
          }),
        ),
        Story.turnStarts(t, "first", { model: modelB.model }),
        Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, opening)),
        Story.when(Thread.steer(t, "clarification", { modelSelection: opening })),
        Story.call(Provider.steerTurn, { threadId: t, text: "clarification" }),
        Story.succeed(Provider.steerTurn),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "next", {
            turnEffort: { id: "reasoningEffort", value: "xhigh", model: modelA.model },
          }),
        ),
        Story.turnStarts(t, "next", { model: modelB.model }),
        Story.when(
          Thread.queue(t, "implement the feature", {
            modelSelection: opening,
            turnEffort: {
              id: "reasoningEffort",
              value: "high",
              model: modelA.model,
              upgrade: true,
            },
          }),
        ),
        Story.when(Thread.queue(t, "status", { modelSelection: opening })),
        Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, opening)),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "implement the feature", { model: modelA.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "status", { model: modelA.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.projection(t, (p) => {
          assert.deepEqual(p.runs[1]?.modelSelection, opening);
          assert.isTrue(p.runs[1]?.autoEffort?.inherited);
          assert.deepEqual(p.runs[2]?.autoEffort, {
            id: "reasoningEffort",
            manual: "low",
            manualModel: modelB.model,
          });
          assert.equal(p.runs[2]?.modelSelection.options?.at(-1)?.value, "high");
          assert.deepEqual(p.thread.modelSelection, p.runs[2]?.modelSelection);
          assert.deepEqual(p.runs[3]?.modelSelection, p.thread.modelSelection);
        }),
        Story.when(
          Thread.send(t, "audit", {
            turnEffort: {
              id: "reasoningEffort",
              value: "xhigh",
              upgrade: true,
              model: modelB.model,
            },
          }),
        ),
        Story.turnStarts(t, "audit", { model: modelA.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "quick", {
            turnEffort: { id: "reasoningEffort", value: "low", upgrade: true },
          }),
        ),
        Story.turnStarts(t, "quick", { model: modelA.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "manual", { modelSelection: opening })),
        Story.turnStarts(t, "manual", { model: modelB.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "keep manual", {
            turnEffort: { id: "reasoningEffort", value: "high", upgrade: true },
          }),
        ),
        Story.turnStarts(t, "keep manual", { model: modelB.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.projection(t, (p) => {
          assert.deepEqual(p.thread.modelSelection, opening);
          assert.deepEqual(p.runs[0]?.autoEffort, {
            id: "reasoningEffort",
            manual: "xhigh",
            manualModel: modelA.model,
          });
          assert.deepEqual(p.runs[0]?.modelSelection, opening);
          assert.equal(p.runs[4]?.modelSelection.options?.at(-1)?.value, "xhigh");
          assert.deepEqual(p.runs[5]?.modelSelection, p.runs[4]?.modelSelection);
          assert.isUndefined(p.runs[6]?.autoEffort);
          assert.deepEqual(p.runs[7]?.modelSelection, opening);
          assert.equal(p.attempts.length, 8);
        }),
      );
    },
  );

  it.effect(
    "uses lower effort only for an eligible single turn and restores work across a queue",
    () => {
      const t = Thread.ref("one-turn-effort");
      const id = "reasoningEffort";
      const working = { ...modelA, options: [{ id, value: "xhigh" }] };
      const lookup = { turnEffort: { id, value: "low", singleTurn: true } } as const;
      const story = Story.make({
        name: "one-turn-effort",
        defaultModel: working,
        providers: { codex_primary: { driver: "codex" } },
        getModel: () =>
          Effect.succeed({
            slug: modelA.model,
            name: "Primary",
            isCustom: false,
            supportsEffortUpdates: true,
            capabilities: {
              optionDescriptors: [
                {
                  id,
                  type: "select",
                  label: "Reasoning",
                  options: ["low", "xhigh"].map((value) => ({ id: value, label: value })),
                },
              ],
            },
          }),
      });
      return story(
        Story.when(Thread.create(t)),
        Story.when(Thread.send(t, "implement", { turnEffort: { id, value: "xhigh" } })),
        Story.turnStarts(t, "implement"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "define DNS", lookup)),
        Story.turnStarts(t, "define DNS"),
        Story.projection(t, (p) => {
          assert.deepEqual(p.thread.modelSelection, working);
          assert.equal(p.runs[1]?.modelSelection.options?.[0]?.value, "low");
          assert.isTrue(p.runs[1]?.autoEffort?.singleTurn);
          assert.equal(p.runs[1]?.providerThreadId, p.runs[0]?.providerThreadId);
        }),
        Story.when(Thread.queue(t, "continue")),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "continue"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "unsupported", { turnEffort: { ...lookup.turnEffort, value: "medium" } }),
        ),
        Story.turnStarts(t, "unsupported"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "what is a cache?", lookup)),
        Story.turnStarts(t, "what is a cache?"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "resume")),
        Story.turnStarts(t, "resume"),
        Story.when(Thread.queue(t, "queued question", lookup)),
        Story.when(Thread.queue(t, "queued work")),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "queued question"),
        Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, working)),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "queued work"),
        Story.emit(Provider.turnCompleted(t)),
        Story.projection(t, (p) => {
          assert.deepEqual(p.thread.modelSelection, working);
          assert.deepEqual(
            p.runs.map((r) => r.modelSelection.options?.[0]?.value),
            ["xhigh", "low", "xhigh", "xhigh", "low", "xhigh", "low", "xhigh"],
          );
          assert.isTrue(p.runs[5]?.autoEffort?.inherited);
          assert.isUndefined(p.runs[5]?.autoEffort?.singleTurn);
          assert.isTrue(p.runs[6]?.autoEffort?.singleTurn);
          assert.isUndefined(p.runs[7]?.autoEffort?.singleTurn);
        }),
      );
    },
  );

  it.effect(
    "resumes Auto in manual chats and scopes manual effort to one immediate or queued turn",
    () => {
      const t = Thread.ref("override");
      const id = "reasoningEffort";
      const working = { ...modelA, options: [{ id, value: "high" }] };
      const manual = { modelSelection: working, turnEffort: { id, manual: "low" } } as const;
      const story = Story.make({
        name: "override",
        defaultModel: { ...modelA, options: [{ id, value: "low" }] },
        providers: { codex_primary: { driver: "codex" } },
      });
      return story(
        Story.when(Thread.create(t)),
        Story.when(Thread.send(t, "manual chat")),
        Story.turnStarts(t, "manual chat"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(
          Thread.send(t, "work", {
            turnEffort: { id, value: "high", upgrade: true, resume: true },
          }),
        ),
        Story.turnStarts(t, "work"),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "one", manual)),
        Story.turnStarts(t, "one"),
        Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, working)),
        Story.when(Thread.queue(t, "two", manual)),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, "two"),
        Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, working)),
        Story.emit(Provider.turnCompleted(t)),
        Story.when(Thread.send(t, "normal")),
        Story.turnStarts(t, "normal"),
        Story.projection(t, (p) => {
          assert.deepEqual(
            p.runs.map((r) => r.modelSelection.options?.[0]?.value),
            ["low", "high", "low", "low", "high"],
          );
          assert.equal(p.runs[2]?.autoEffort?.overridden, "high");
          assert.equal(p.runs[3]?.autoEffort?.overridden, "high");
          assert.isUndefined(p.runs[4]?.autoEffort?.overridden);
        }),
        Story.emit(Provider.turnCompleted(t)),
      );
    },
  );

  it.effect("borrows Low for a brief question in an existing Max conversation", () => {
    const t = Thread.ref("max-effort");
    const id = "effort";
    const working = { ...modelA, options: [{ id, value: "max" }] };
    const story = Story.make({
      name: "max-effort",
      defaultModel: working,
      providers: { codex_primary: { driver: "codex" } },
      getModel: () =>
        Effect.succeed({
          slug: modelA.model,
          name: "Primary",
          isCustom: false,
          supportsEffortUpdates: true,
          capabilities: {
            optionDescriptors: [
              {
                id,
                type: "select",
                label: "Reasoning",
                options: ["low", "medium", "high", "xhigh", "max"].map((value) => ({
                  id: value,
                  label: value,
                })),
              },
            ],
          },
        }),
    });
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "prior manual turn")),
      Story.turnStarts(t, "prior manual turn"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(
        Thread.send(t, "define DNS", {
          turnEffort: { id, value: "low", singleTurn: true, resume: true },
        }),
      ),
      Story.turnStarts(t, "define DNS"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(
        Thread.send(t, "explain", { turnEffort: { id, value: "medium", singleTurn: true } }),
      ),
      Story.turnStarts(t, "explain"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(
        Thread.send(t, "lower the effort", { turnEffort: { id, value: "high", singleTurn: true } }),
      ),
      Story.turnStarts(t, "lower the effort"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "resume")),
      Story.turnStarts(t, "resume"),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, (p) => {
        assert.deepEqual(
          p.runs.map((r) => r.modelSelection.options?.[0]?.value),
          ["max", "low", "medium", "high", "max"],
        );
        assert.equal(p.runs[1]?.autoEffort?.manual, "max");
        assert.deepEqual(p.thread.modelSelection, working);
      }),
    );
  });

  it.effect("keeps the original work preference when Low steps up to Medium", () => {
    const t = Thread.ref("step-up-effort");
    const id = "reasoningEffort";
    const story = Story.make({
      name: "step-up-effort",
      defaultModel: { ...modelA, options: [{ id, value: "xhigh" }] },
      providers: { codex_primary: { driver: "codex" } },
    });
    return story(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "lookup", { turnEffort: { id, value: "low" } })),
      Story.turnStarts(t, "lookup"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "explain", { turnEffort: { id, value: "medium", upgrade: true } })),
      Story.turnStarts(t, "explain"),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, (p) => {
        assert.equal(p.thread.modelSelection.options?.[0]?.value, "medium");
        assert.equal(p.runs[1]?.autoEffort?.manual, "low");
        assert.isTrue(p.runs[1]?.autoEffort?.restoreExtraHigh);
        assert.equal(p.runs[1]?.providerThreadId, p.runs[0]?.providerThreadId);
      }),
    );
  });

  it.effect("retries a failed selection restart session open before completing", () => {
    const story = Story.make({
      name: "selection-restart-retry-open",
      defaultModel: modelA,
      providers: {
        codex_primary: {
          driver: "codex",
          scriptOpenSession: true,
          planSelectionTransition: ({ current, target }) =>
            Effect.succeed(
              current.model === target.model
                ? { type: "apply_on_next_turn" }
                : { type: "restart_session" },
            ),
        },
      },
    });
    const t1 = Thread.ref("retry-open");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "first")),
      Story.call(Provider.openSession, { threadId: t1, model: modelA.model }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(t1, "first", { model: modelA.model }),

      // Restart active turn on model B: old turn interrupts, first replacement open fails,
      // outbox retry opens the replacement session cleanly and completes the run.
      Story.when(Thread.restart(t1, "second", { modelSelection: modelB })),
      Story.turnInterrupts(t1),
      Story.call(Provider.openSession, { threadId: t1, model: modelB.model }),
      Story.fail(Provider.openSession, Provider.openSessionError("simulated open failure")),
      Story.advance("10 seconds"),
      Story.call(Provider.openSession, { threadId: t1, model: modelB.model }),
      Story.succeed(Provider.openSession),
      Story.turnStarts(t1, "second", { model: modelB.model }),
      Story.emit(Provider.turnCompleted(t1)),

      Story.runs(t1, ["completed"]),
      Story.projection(t1, (p) => {
        assert.deepEqual(
          p.attempts.map((attempt) => attempt.status),
          ["superseded", "completed"],
        );
        assert.deepEqual(
          p.providerTurns.map((turn) => turn.status),
          ["interrupted", "completed"],
        );
        assert.isFalse(
          p.turnItems.some(
            (item) => item.type === "run_interrupt_request" || item.type === "run_interrupt_result",
          ),
        );
        assert.equal(p.runs.at(-1)?.modelSelection.model, modelB.model);
        assert.deepEqual(
          p.turnItems.flatMap((item) =>
            item.type === "user_message" && item.modelSwitch !== undefined
              ? [item.modelSwitch]
              : [],
          ),
          [{ from: modelA, to: modelB }],
        );
        const replacement = p.providerSessions.find((session) => session.model === modelB.model);
        assert.isDefined(replacement);
        assert.equal(p.providerThreads[0]?.providerSessionId, replacement.id);
        assert.notEqual(p.providerSessions[0]?.id, replacement.id);
      }),
    );
  });

  const accountSwitchModes = ["active", "pooled", "active-pooled", "separate-home"] as const;

  it.effect.each(accountSwitchModes)(
    "preserves native history only for compatible account switches (%s)",
    (mode) => {
      const active = mode === "active" || mode === "active-pooled";
      const separateHome = mode === "separate-home";
      const pooled = mode === "pooled" || mode === "active-pooled";
      const capabilities = pooled
        ? {}
        : {
            sessions: {
              supportsMultipleProviderThreadsPerSession: false,
              supportsModelSwitchInSession: false,
            },
          };
      const primarySelection = { instanceId: primaryId, model: "gpt-5.4" };
      const shadowSelection = { instanceId: shadowId, model: "gpt-5.4" };
      const story = Story.make({
        name: `account-switch-${mode}`,
        defaultModel: primarySelection,
        providers: {
          codex_primary: {
            driver: "codex",
            capabilities,
            scriptResumeThread: true,
            continuationKey: separateHome ? "codex:home:/primary" : "codex:home:/shared",
          },
          codex_shadow: {
            driver: "codex",
            capabilities,
            scriptResumeThread: true,
            continuationKey: separateHome ? "codex:home:/shadow" : "codex:home:/shared",
          },
        },
      });
      const { codex_primary: primary, codex_shadow: shadow } = story.providers;
      const t1 = Thread.ref(`switch-${mode}`);
      let originalProviderThreadId = "";
      let originalSessionId = "";

      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.send(t1, "first")),
        Story.turnStarts(t1, "first", { provider: primary }),
        ...(active ? [] : [Story.emit(Provider.turnCompleted(t1))]),
        Story.projection(t1, (p) => {
          const current = p.providerThreads.find((pt) => pt.id === p.thread.activeProviderThreadId);
          assert.isDefined(current);
          originalProviderThreadId = current.id;
          originalSessionId = current.providerSessionId ?? "";
        }),

        Story.when(
          active
            ? Thread.restart(t1, "second", { modelSelection: shadowSelection })
            : Thread.send(t1, "second", { modelSelection: shadowSelection }),
        ),
        ...(active ? [Story.turnInterrupts(t1, { provider: primary })] : []),
        ...(pooled
          ? [
              Story.call(primary.unloadThread, { threadId: t1 }),
              Story.succeed(primary.unloadThread),
            ]
          : []),

        ...(separateHome
          ? [
              // Incompatible account home creates a fresh thread with handoff, never resumes.
              Story.turnStarts(t1, /first[\s\S]*second/, { provider: shadow }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const target = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.isDefined(target);
                assert.notEqual(target.id, originalProviderThreadId);
                assert.lengthOf(p.contextHandoffs, 1);
                assert.lengthOf(p.contextTransfers, 1);
                assert.deepEqual(
                  p.turnItems.flatMap((item) =>
                    item.type === "handoff" ? [item.contextHandoffId] : [],
                  ),
                  [p.contextHandoffs[0]!.id],
                );
              }),
            ]
          : [
              // Compatible account home resumes the native thread directly with no handoff,
              // then round-trips back to the original instance just as cleanly.
              Story.call(shadow.resumeThread, { threadId: t1 }),
              Story.succeed(shadow.resumeThread),
              Story.turnStarts(t1, "second", { provider: shadow }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const target = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.isDefined(target);
                assert.equal(target.id, originalProviderThreadId);
                assert.equal(target.providerInstanceId, shadowId);
                assert.notEqual(target.providerSessionId, originalSessionId);
                assert.isEmpty(p.contextHandoffs);
                assert.isEmpty(p.contextTransfers);
              }),

              Story.when(Thread.send(t1, "third", { modelSelection: primarySelection })),
              ...(pooled
                ? [
                    Story.call(shadow.unloadThread, { threadId: t1 }),
                    Story.succeed(shadow.unloadThread),
                  ]
                : []),
              Story.call(primary.resumeThread, { threadId: t1 }),
              Story.succeed(primary.resumeThread),
              Story.turnStarts(t1, "third", { provider: primary }),
              Story.emit(Provider.turnCompleted(t1)),
              Story.projection(t1, (p) => {
                const returned = p.providerThreads.find(
                  (pt) => pt.id === p.thread.activeProviderThreadId,
                );
                assert.equal(returned?.id, originalProviderThreadId);
                assert.equal(returned?.providerInstanceId, primaryId);
                assert.isEmpty(p.contextHandoffs);
              }),
            ]),
      );
    },
  );

  it.effect("[#54516] retries the release after the old account keeps a steered thread", () => {
    const primarySelection = { instanceId: primaryId, model: "gpt-5.4" };
    const shadowSelection = { instanceId: shadowId, model: "gpt-5.4" };
    const account = {
      driver: "codex",
      scriptResumeThread: true,
      continuationKey: "codex:home:/shared",
    } as const;
    const story = Story.make({
      name: "account-switch-unreleased",
      defaultModel: primarySelection,
      providers: { codex_primary: account, codex_shadow: account },
    });
    const { codex_primary: primary, codex_shadow: shadow } = story.providers;
    const t1 = Thread.ref("switch-unreleased");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.send(t1, "first")),
      Story.turnStarts(t1, "first", { provider: primary }),
      Story.when(Thread.restart(t1, "second", { modelSelection: shadowSelection })),
      Story.turnInterrupts(t1, { provider: primary }),
      Story.call(primary.unloadThread, { threadId: t1 }),
      Story.fail(
        primary.unloadThread,
        (call) =>
          new ProviderAdapterProtocolError({ driver: call.driver, detail: "thread not closed" }),
      ),
      Story.runs(t1, ["failed"]),

      Story.when(Thread.send(t1, "third", { modelSelection: shadowSelection })),
      Story.call(primary.unloadThread, { threadId: t1 }),
      Story.succeed(primary.unloadThread),
      Story.call(shadow.resumeThread, { threadId: t1 }),
      Story.succeed(shadow.resumeThread),
      // The failed run's message never reached a provider, so it goes along with this one.
      Story.turnStarts(t1, /second[\s\S]*third/, { provider: shadow }),
      Story.emit(Provider.turnCompleted(t1)),
      Story.runs(t1, ["failed", "completed"]),
      Story.projection(t1, (p) => {
        assert.lengthOf(p.providerThreads, 1);
        assert.equal(p.providerThreads[0]?.providerInstanceId, shadowId);
      }),
    );
  });
});

describe("Regressions: Selection Restart & Workspace Handoff", () => {
  const codexModel = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "restart-model-a",
  };

  it.effect.each([{ mode: "pooled" }, { mode: "exclusive" }] as const)(
    "[#22971] [#39410] a workspace handoff on a $mode session resumes in the worktree",
    ({ mode }) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`story-handoff-${mode}`);
        const handoffCwd = yield* checkpointWorkspace(`story-handoff-${mode}-target`);
        const exclusive = mode === "exclusive";
        let nativeThreadId: string | undefined;
        const story = Story.make({
          name: `workspace-handoff-${mode}`,
          defaultModel: codexModel,
          providers: {
            codex: {
              driver: "codex",
              scriptResumeThread: true,
              capabilities: exclusive
                ? {
                    sessions: {
                      supportsMultipleProviderThreadsPerSession: false,
                      supportsModelSwitchInSession: false,
                    },
                  }
                : {},
            },
          },
        });
        const t1 = Thread.ref(`handoff-${mode}`);
        const handoffTool = {
          id: TurnItemId.make(`turn-item:handoff:${mode}:tool`),
          type: "dynamic_tool",
          toolName: exclusive
            ? "mcp__orbicient__orbicient_worktree_handoff"
            : "orbicient.orbicient_worktree_handoff",
          input: { branch: "repro-handoff" },
          output: null,
        } as const;

        yield* story(
          Story.when(Thread.create(t1, { worktreePath: cwd })),
          Story.when(Thread.send(t1, "move to a worktree")),
          Story.call(Provider.startTurn, { threadId: t1, text: "move to a worktree", cwd }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(t1)),
          Story.projection(t1, (p) => {
            nativeThreadId = p.providerThreads[0]?.nativeThreadRef?.nativeId ?? undefined;
            assert.isDefined(nativeThreadId);
          }),
          Story.emit(Provider.turnItem(t1, { ...handoffTool, status: "running" })),

          // Handoff rebinds the thread's worktree and commits a queued continuation in one command.
          Story.when(
            Thread.updateMetadata(t1, {
              branch: "repro-handoff",
              worktreePath: handoffCwd,
              continuation: "resume",
            }),
          ),
          // Pooled sessions interrupt and unload the old turn; the server settles the handoff run as completed.
          ...(exclusive
            ? []
            : [
                Story.call(Provider.interruptTurn, { threadId: t1 }),
                Story.succeed(Provider.interruptTurn),
                Story.emit(Provider.turnItem(t1, { ...handoffTool, status: "interrupted" })),
                Story.emit(Provider.noWait(Provider.turnInterrupted(t1))),
                Story.call(Provider.unloadThread, { threadId: t1 }),
                Story.succeed(Provider.unloadThread),
              ]),
          Story.call(Provider.resumeThread, { threadId: t1, nativeThreadId: /^native:/ }),
          Story.succeed(Provider.resumeThread),
          Story.call(Provider.startTurn, {
            threadId: t1,
            text: /Handoff succeeded\..*If work remains, continue here\. Otherwise, confirm the move and stop\./,
            cwd: handoffCwd,
          }),
          Story.succeed(Provider.startTurn),
          Story.emit(Provider.turnRunning(t1)),
          Story.emit(Provider.turnCompleted(t1)),

          Story.runs(t1, ["completed", "completed"]),
          Story.projection(t1, (p) => {
            assert.equal(p.thread.worktreePath, handoffCwd);
            assert.deepEqual(
              p.turnItems.filter((item) => item.type === "user_message").map((item) => item.text),
              ["move to a worktree"],
            );
            assert.isTrue(
              p.turnItems.some(
                (item) => item.type === "notification" && item.summary === "Resumed thread",
              ),
            );
            assert.equal(p.runs[1]?.providerThreadId, p.runs[0]?.providerThreadId);
            assert.equal(p.providerThreads[0]?.nativeThreadRef?.nativeId, nativeThreadId);
            assert.isFalse(
              p.turnItems.some(
                (item) => item.type === "run_interrupt_result" || item.type === "error",
              ),
            );
            assert.equal(
              p.turnItems.find((item) => item.id === handoffTool.id)?.status,
              "completed",
            );
          }),
        );
      }),
  );

  it.effect("[#64083] a handoff that lands after Stop moves the thread without resuming it", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("story-handoff-stopped");
      const handoffCwd = yield* checkpointWorkspace("story-handoff-stopped-target");
      const story = Story.make({ name: "handoff-stopped-caller", defaultModel: codexModel });
      const t1 = Thread.ref("handoff-stopped-caller");
      yield* story(
        Story.when(Thread.create(t1, { worktreePath: cwd })),
        Story.when(Thread.send(t1, "move to a worktree")),
        Story.call(Provider.startTurn, { threadId: t1, cwd }),
        Story.succeed(Provider.startTurn),
        Story.emit(Provider.turnRunning(t1)),
        Story.when(Thread.interrupt(t1)),
        Story.call(Provider.interruptTurn, { threadId: t1 }),
        Story.when(Thread.updateMetadata(t1, { worktreePath: handoffCwd, continuation: "resume" })),
        Story.succeed(Provider.interruptTurn),
        Story.emit(Provider.turnInterrupted(t1)),
        Story.call(Provider.unloadThread, { threadId: t1 }),
        Story.succeed(Provider.unloadThread),
        Story.runs(t1, ["interrupted"]),
        Story.projection(t1, (p) => {
          assert.equal(p.thread.worktreePath, handoffCwd);
        }),
      );
    }),
  );

  it.effect(
    "[PR #27141] Stop during a restart interrupts the turn the restart could not stop",
    () => {
      const story = Story.make({ name: "stop-during-restart", defaultModel: codexModel });
      const t1 = Thread.ref("stop-during-restart");
      const softCancel = Story.tag("soft-cancel", Provider.interruptTurn);
      const hardStop = Story.tag("hard-stop", Provider.interruptTurn);

      return story(
        Story.runningTurn(t1, "first"),
        // Restart's soft interrupt hangs (wedged provider); user Stop sends requestRuntimeRestart=true.
        Story.when(Thread.restart(t1, "Are you still going?")),
        Story.call(softCancel, { threadId: t1 }),
        Story.when(Thread.interrupt(t1)),
        Story.call(hardStop, { threadId: t1, requestRuntimeRestart: true }),
        Story.succeed(hardStop),
        Story.emit(Provider.turnInterrupted(t1)),

        Story.runs(t1, ["interrupted"]),
        Story.projection(t1, (p) => {
          assert.deepEqual(
            p.providerTurns.map((turn) => turn.status),
            ["interrupted"],
          );
        }),
      );
    },
  );

  it.effect(
    "[#66454] recovering a stopped turn keeps a late report that its prompt was dropped",
    () => {
      const thread = Thread.ref("stopped-restart-dropped");
      const restart = Story.tag("restart", Provider.interruptTurn);
      const reported = Story.projection(thread, ({ providerTurns }) => {
        assert.isTrue(providerTurns[0]?.promptDropped);
      });
      return Story.make({ name: "stopped-restart-dropped" })(
        Story.runningTurn(thread, "first"),
        Story.when(Thread.restart(thread, "second")),
        Story.call(restart, { threadId: thread }),
        Story.when(Thread.stop(thread)),
        Story.call(Provider.interruptTurn, { threadId: thread, requestRuntimeRestart: true }),
        Story.succeed(Provider.interruptTurn),
        Story.advance("3 seconds"),
        Story.runs(thread, ["interrupted"]),
        Story.when(Thread.send(thread, "third")),
        Story.call(Provider.interruptTurn, { threadId: thread, requestRuntimeRestart: true }),
        Story.emit(Provider.turnInterrupted(thread, { promptDropped: true })),
        reported,
        Story.succeed(Provider.interruptTurn),
        reported,
        Story.turnStarts(thread, /third/),
        Story.emit(Provider.turnCompleted(thread)),
      );
    },
  );
});
