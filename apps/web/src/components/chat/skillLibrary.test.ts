import { expect, it } from "vite-plus/test";

import {
  commandSkills,
  mentionedSkills,
  pickableSkills,
  skillInsertion,
  skillWarning,
} from "./skillLibrary";
import { frequentSkills, recordSkills } from "./skillHistory";

const available = { name: "web:review", path: "/repo/SKILL.md", enabled: true };

it("offers only enabled user skills that the composer can represent as one token", () => {
  expect(
    pickableSkills([
      available,
      { ...available, name: "WEB:REVIEW" },
      { ...available, name: "private", userInvocable: false },
      { ...available, name: "disabled", enabled: false },
      { ...available, name: "two words" },
      { ...available, name: "code\n$review" },
      { ...available, name: "100k" },
    ]),
  ).toEqual([available]);
  expect([...mentionedSkills("€web:review $web:review $unknown", [available])]).toEqual([
    "web:review",
  ]);
  expect(skillInsertion("Hello", ["a", "b"])).toBe(" $a $b ");
  expect(skillInsertion("Hello\n", ["a"])).toBe("$a ");
});

it("identifies Claude commands only at the start and leaves session controls to the slash menu", () => {
  const catalog = commandSkills([
    { name: "web:design" },
    { name: "compact" },
    { name: "clear" },
    { name: "bad name" },
  ]);
  expect(catalog.map((skill) => skill.name)).toEqual(["web:design"]);
  expect([...mentionedSkills("/web:design home", catalog, true)]).toEqual(["web:design"]);
  expect([...mentionedSkills("Discuss /web:design", catalog, true)]).toEqual([]);
});

it("distinguishes likely overlaps from an ordinary combination", () => {
  expect(skillWarning(["plugin:deslop"], "Plan the prototype")).toBe("cleanup");
  expect(skillWarning(["deslop"], "Clean up this finished diff")).toBeNull();
  expect(skillWarning(["code-review", "security-audit"], "")).toBe("review");
  expect(skillWarning(["plugin:frontend-design", "ui-polish", "brand"], "")).toBe("design");
  expect(skillWarning(["test-app", "docs", "fix"], "")).toBe("many");
  expect(skillWarning(["test-app", "docs"], "")).toBeNull();
});

it("keeps at most 50 turns unless disabled, counting each skill once per turn even across replays", () => {
  const entry = { runId: "1", requested: ["review"], invoked: [] };
  expect(recordSkills(false, entry)).toBe(false);
  const first = recordSkills([], entry);
  expect(recordSkills(first, entry)).toBe(first);
  let history = recordSkills(first, { ...entry, invoked: ["review", "design"] });
  expect([...frequentSkills(history)]).toEqual([
    ["review", 1],
    ["design", 1],
  ]);
  for (let i = 2; i <= 51; i++) history = recordSkills(history, { ...entry, runId: String(i) });
  expect(history).toHaveLength(50);
  expect([...frequentSkills(history)]).toEqual([["review", 50]]);
});
