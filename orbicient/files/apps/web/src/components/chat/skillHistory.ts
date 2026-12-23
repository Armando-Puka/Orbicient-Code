import * as Schema from "effect/Schema";

import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

export function skillScope(environmentId: string, projectId: string | null, instanceId: string) {
  return JSON.stringify([environmentId, projectId, instanceId]);
}

const SkillNames = Schema.Array(Schema.String);
const Observation = Schema.Struct({
  runId: Schema.String,
  requested: SkillNames,
  invoked: SkillNames,
});
// A missing key defaults to on. Store false because writing null removes the key.
const History = Schema.Union([Schema.Literal(false), Schema.Array(Observation)]);

export function usePinnedSkills(scope: string) {
  return useLocalStorage("orbicient:pinned-skills:" + scope, [], SkillNames);
}

function historyKey(scope: string) {
  return "orbicient:skill-history:" + scope;
}

export function useSkillHistory(scope: string) {
  return useLocalStorage(historyKey(scope), [], History);
}

export function saveSkillObservation(scope: string, observation: typeof Observation.Type) {
  const key = historyKey(scope);
  const history = readLocalStorageValue(key, [], History);
  const next = recordSkills(history, observation);
  if (next !== history) writeLocalStorageValue(key, next, [], History);
}

export function recordSkills(history: typeof History.Type, observation: typeof Observation.Type) {
  if (!history) return false;
  const previous = history.find((entry) => entry.runId === observation.runId);
  const requested = [...new Set([...(previous?.requested ?? []), ...observation.requested])];
  const invoked = [...new Set([...(previous?.invoked ?? []), ...observation.invoked])];
  if (
    previous &&
    previous.requested.length === requested.length &&
    previous.invoked.length === invoked.length
  )
    return history;
  return [
    ...history.filter((entry) => entry !== previous),
    { runId: observation.runId, requested, invoked },
  ].slice(-50);
}

export function frequentSkills(history: typeof History.Type) {
  const counts = new Map<string, number>();
  for (const entry of history || []) {
    for (const name of new Set([...entry.requested, ...entry.invoked])) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}
