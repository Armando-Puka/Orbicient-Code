import {
  chooseTurnEffort,
  offersQuickEffort,
  ShadowHistory,
} from "@t3tools/client-runtime/shadow-effort";
import type {
  EnvironmentId,
  ModelSelection,
  OrchestrationV2Run,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { readEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import type { ProviderInstanceEntry } from "../../providerInstances";

const Auto = Schema.Struct({
  enabled: Schema.Boolean,
  quick: Schema.optionalKey(Schema.Struct({ instance: Schema.String, slug: Schema.String })),
});
const initial: typeof Auto.Type = { enabled: false };
const autoKey = (scope: string) => "orbicient:auto-effort:v1:" + scope;
export const historyKey = (scope: string) => "orbicient:shadow:v1:" + scope;

export function useAutoEffort(scope: string) {
  return useLocalStorage(autoKey(scope), initial, Auto);
}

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

export function readAutoEffort(input: {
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
  const auto = readLocalStorageValue(autoKey(scope), initial, Auto);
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
  const choice = chooseTurnEffort({
    history,
    selection: input.selection,
    models: entry.models,
    threadId: input.threadId,
    text: input.text,
    previousRun: input.previousRun,
    attached: input.attached,
    quickModel,
  });
  if (!ready && (choice?.singleTurn || choice?.value === "medium")) return;
  return choice;
}
