import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts/server";
import { matchInlineSkills } from "@t3tools/shared/inlineSkills";
import { searchProviderSkills } from "../../providerSkillSearch";

// Claude advertises its skills and commands together. Keep session controls in their own menu.
export function commandSkills(
  commands: readonly ServerProviderSlashCommand[],
): ServerProviderSkill[] {
  return commands
    .filter(
      ({ name }) =>
        /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(name) &&
        !["compact", "clear", "model", "side", "btw", "usage-limits"].includes(name.toLowerCase()),
    )
    .map(({ name, description }) => ({
      name,
      displayName: "/" + name,
      description,
      path: "",
      enabled: true,
    }));
}

export function pickableSkills(skills: readonly ServerProviderSkill[]) {
  return searchProviderSkills(skills, "").filter((skill) => {
    const token = "$" + skill.name;
    return matchInlineSkills(token, [skill]).next().value?.rawText === token;
  });
}

export function mentionedSkills(
  prompt: string,
  skills: readonly ServerProviderSkill[],
  commands = false,
) {
  if (commands) {
    const name = /^\/([^\s]+)/u.exec(prompt)?.[1];
    return new Set(name && skills.some((skill) => skill.name === name) ? [name] : []);
  }
  return new Set(Array.from(matchInlineSkills(prompt, skills), ({ skill }) => skill.name));
}

export function skillInsertion(prompt: string, names: readonly string[]) {
  const prefix = prompt && !/\s$/u.test(prompt) ? " " : "";
  return prefix + names.map((name) => "$" + name).join(" ") + " ";
}

export function skillWarning(names: readonly string[], prompt: string) {
  const ids = names.map((name) => name.toLowerCase().split(":").at(-1) ?? "");
  if (
    ids.includes("deslop") &&
    (ids.length > 1 ||
      !prompt.trim() ||
      /\b(plan|brainstorm|explore|design|prototype|build)\b/i.test(prompt))
  ) {
    return "cleanup";
  }
  if (ids.filter((id) => /\b(review|audit|reviewer)\b/.test(id)).length > 1) return "review";
  if (ids.filter((id) => /\b(ui|ux|design|frontend|front-end)\b/.test(id)).length > 1)
    return "design";
  if (names.length >= 3) return "many";
  return null;
}

// A literal name match is explainable without reading skill files or sending a draft anywhere.
export function matchesSkillTopic(skill: ServerProviderSkill, words: ReadonlySet<string>) {
  const topics = (skill.name.split(":").at(-1) ?? "").toLowerCase().split(/[-_]/);
  return topics.some(
    (word) =>
      word.length >= 5 &&
      !["skill", "skills", "create", "build", "check", "tools"].includes(word) &&
      words.has(word),
  );
}
