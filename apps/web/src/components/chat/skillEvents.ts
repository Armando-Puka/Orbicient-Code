import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { claudeSkillInvocation, collectToolFilePaths } from "@t3tools/shared/toolActivity";

import { mentionedSkills } from "./skillLibrary";

type Item = ThreadStructure["turnItems"][number];
export type SkillEvent = {
  name: string;
  kind: "request" | "call" | "read";
  status: Item["status"];
};

function readPath(item: Item) {
  if (item.type === "dynamic_tool" && (item.toolName === "Read" || item.toolName === "read_file")) {
    return collectToolFilePaths(item.input)[0];
  }
  if (item.type === "command_execution" && item.input.endsWith("SKILL.md")) {
    return /^(?:\/bin\/)?cat (?:-- )?([^\s;&|<>]+\/SKILL\.md)$/u.exec(item.input)?.[1];
  }
  return undefined;
}

export function currentSkillEvents(
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
  items: readonly Item[],
  skills: readonly ServerProviderSkill[],
  commands = false,
) {
  const events = new Map<string, SkillEvent>();
  const requests = new Set<string>();
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.runId !== run.id || item.toolNonExecutionKind) continue;
    if (item.type === "user_message") {
      for (const name of mentionedSkills(item.text, skills, commands)) requests.add(name);
      if (item.messageId === run.userMessageId) break;
      continue;
    }
    const call =
      item.type === "dynamic_tool" ? claudeSkillInvocation(item.toolName, item.input) : undefined;
    const path = call ? undefined : readPath(item);
    const name =
      call?.name ?? (path ? skills.find((skill) => skill.path === path)?.name : undefined);
    if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(name)) continue;
    const previous = events.get(name);
    if (previous && (!call || previous.kind === "call")) continue;
    events.set(name, { name, kind: call ? "call" : "read", status: item.status });
  }
  for (const name of requests) {
    if (!events.has(name)) events.set(name, { name, kind: "request", status: "pending" });
  }
  return {
    events: [...events.values()],
    requested: [...requests],
    invoked: [...events.values()]
      .filter((event) => event.kind === "call")
      .map((event) => event.name),
  };
}
