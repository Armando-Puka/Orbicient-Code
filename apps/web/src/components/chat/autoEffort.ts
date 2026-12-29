import {
  effortJudgePrompt,
  offersQuickEffort,
  ShadowHistory,
} from "@t3tools/client-runtime/shadow-effort";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBridge, TaskIntent } from "@t3tools/contracts/ipc";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { readLocalStorageValue } from "../../hooks/useLocalStorage";
import { readEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";

import { planEffort, readAutoSettings, historyKey } from "./EffortPicker";

export function quickChoices(
  environmentId: EnvironmentId,
  entry: ProviderInstanceEntry,
  current: string | null,
) {
  const primary =
    entry.models.find((m) => m.slug === current) ??
    (current === null ? (entry.models.find((m) => m.isDefault) ?? entry.models[0]) : undefined);
  const choices = getAppModelOptionsForInstance(readEnvironmentSettings(environmentId), entry);
  return choices.filter((option) =>
    entry.models.some((model) => model.slug === option.slug && offersQuickEffort(model, primary)),
  );
}

// Bridge the optimistic send and the first observed run without retaining any prompt text.
const decisions = new Map<string, TaskIntent | null>();
export const localIntents: ReadonlyMap<string, TaskIntent | null> = decisions;

async function judgeIntent(classify: NonNullable<DesktopBridge["classifyTask"]>, prompt: string) {
  let timer: number | undefined;
  try {
    return await Promise.race([
      classify(prompt),
      new Promise<null>((resolve) => {
        timer = window.setTimeout(() => resolve(null), 1600);
      }),
    ]);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function readAutoEffort(input: {
  messageId: MessageId;
  allowJudge: boolean;
  environmentId: EnvironmentId;
  projectId: string;
  threadId: ThreadId;
  selection: ModelSelection;
  entries: readonly ProviderInstanceEntry[];
  text: string;
  previousRun: OrchestrationV2Run | undefined;
  attached: boolean;
}) {
  const scope = JSON.stringify([input.environmentId, input.projectId]);
  const auto = readAutoSettings(scope);
  if (!auto.enabled) return;
  const history = readLocalStorageValue(historyKey(scope), [], ShadowHistory);
  const entry = input.entries.find(
    (candidate) => candidate.instanceId === input.selection.instanceId,
  );
  if (!history || !entry) return;
  const ready = entry.status === "ready" && !entry.snapshot.modelsRetained;
  if (!input.previousRun && !ready) return;
  const quickModel =
    !input.previousRun && auto.quick?.instance === entry.instanceId
      ? quickChoices(input.environmentId, entry, input.selection.model).find(
          (option) => option.slug === auto.quick?.slug,
        )?.slug
      : undefined;
  const candidate = {
    history,
    selection: input.selection,
    models: entry.models,
    threadId: input.threadId,
    text: input.text,
    previousRun: input.previousRun,
    resume: ready,
    attached: input.attached,
    quickModel,
  };
  const classify = ready && auto.judge && input.allowJudge && window.desktopBridge?.classifyTask;
  const prompt = classify && effortJudgePrompt(candidate);
  let intent: TaskIntent | null = null;
  if (classify && prompt) {
    intent = await judgeIntent(classify, prompt);
    const current = readAutoSettings(scope);
    if (!current.enabled || !readLocalStorageValue(historyKey(scope), [], ShadowHistory)) return;
    if (!current.judge) intent = null;
    decisions.set(input.messageId, intent);
    if (decisions.size > 50) decisions.delete(decisions.keys().next().value!);
  }
  return planEffort(candidate, intent ?? undefined);
}
