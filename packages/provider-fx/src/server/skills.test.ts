import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { discoverFxSkills } from "./skills.ts";

describe("discoverFxSkills", () => {
  // fx 0.0.13 scans workspace roots from the workspace up to HOME and lists
  // workspace roots, then compatibility roots in scan order (skillGroupRank in
  // src/core/skills/skill_runtime.zig). Of HOME, only ~/.agents/skills is read.
  it.effect("lists skills in fx's own order", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // The workspace sits under the fake HOME, so the upward walk stops there.
      // fx compares real paths, and macOS temp folders sit behind a /private link.
      const home = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fx-skills-home-" }),
      );
      const parent = path.join(home, "projects");
      const workspace = path.join(parent, "app");
      const writeSkill = (root: string, name: string) =>
        fileSystem
          .makeDirectory(path.join(root, name), { recursive: true })
          .pipe(
            Effect.andThen(
              fileSystem.writeFileString(
                path.join(root, name, "SKILL.md"),
                `---\nname: ${name}\ndescription: ${name} skill\n---\n\nBody.\n`,
              ),
            ),
          );
      yield* writeSkill(path.join(workspace, ".claude/skills"), "workspace-claude");
      yield* writeSkill(path.join(workspace, ".fx/skills"), "workspace-fx");
      yield* writeSkill(path.join(parent, ".agents/skills"), "parent-agents");
      yield* writeSkill(path.join(parent, "skills"), "parent-shared");
      yield* writeSkill(path.join(home, ".claude/skills"), "home-claude");
      yield* writeSkill(path.join(home, ".fx/skills"), "home-fx");
      // HOME is not a workspace ancestor, and ~/skills is no fx root.
      yield* writeSkill(path.join(home, "skills"), "home-shared");

      const skills = yield* discoverFxSkills({ cwd: workspace, environment: { HOME: home } });

      assert.deepEqual(
        skills.map((skill) => skill.name),
        ["workspace-fx", "parent-shared", "workspace-claude", "parent-agents"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  // For `$review` with two skills of exactly that name, fx's model loads the
  // first in scan order, so only that one is offered; `Review` is a separate
  // skill `$Review` loads. fx skips a SKILL.md whose frontmatter has no name
  // or never closes.
  it.effect("offers the skill fx loads for each name", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // fx compares real paths, and macOS temp folders sit behind a /private link.
      const home = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fx-skills-home-" }),
      );
      const workspace = path.join(home, "app");
      const writeSkillFile = (folder: string, contents: string) =>
        fileSystem
          .makeDirectory(folder, { recursive: true })
          .pipe(
            Effect.andThen(fileSystem.writeFileString(path.join(folder, "SKILL.md"), contents)),
          );
      yield* writeSkillFile(
        path.join(workspace, ".fx/skills/review"),
        "---\nname: review\n---\nBody.\n",
      );
      yield* writeSkillFile(
        path.join(workspace, ".claude/skills/review"),
        "---\nname: Review\n---\n",
      );
      yield* writeSkillFile(path.join(workspace, ".fx/skills/plain"), "No frontmatter.\n");
      yield* writeSkillFile(
        path.join(workspace, ".fx/skills/unnamed"),
        "---\ndescription: Missing name\n---\n",
      );
      yield* writeSkillFile(path.join(workspace, ".fx/skills/unclosed"), "---\nname: unclosed\n");
      // A continued plain value is fx's `unsupported_multiline`, and fx trims
      // only spaces and tabs, so a trailing vertical tab is a control byte:
      // both these `review`s are invalid and the valid ones stay the only two.
      yield* writeSkillFile(
        path.join(workspace, ".codex/skills/review"),
        "---\nname: review\u000b\n---\n",
      );
      yield* writeSkillFile(
        path.join(home, ".agents/skills/review"),
        "---\nname: review\ndescription: first line\n  second line\n---\n",
      );
      // fx sees no frontmatter after a byte-order mark, so this one is
      // `bom-folder`, not `bom-name`, and its body may run past 1 MB.
      yield* fileSystem.makeDirectory(path.join(workspace, ".fx/skills/bom-folder"), {
        recursive: true,
      });
      yield* fileSystem.writeFile(
        path.join(workspace, ".fx/skills/bom-folder/SKILL.md"),
        new Uint8Array([
          0xef,
          0xbb,
          0xbf,
          ...new TextEncoder().encode(`---\nname: bom-name\n---\n${"x".repeat(1_100_000)}`),
        ]),
      );
      // A literal U+FFFD is valid text to fx; an invalid UTF-8 byte is not.
      yield* writeSkillFile(
        path.join(workspace, ".fx/skills/replacement"),
        "---\nname: replacement\ndescription: Replace \ufffd in imported text.\n---\n",
      );
      yield* fileSystem.makeDirectory(path.join(workspace, ".fx/skills/bad-bytes"), {
        recursive: true,
      });
      yield* fileSystem.writeFile(
        path.join(workspace, ".fx/skills/bad-bytes/SKILL.md"),
        new Uint8Array([
          ...new TextEncoder().encode("---\nname: bad"),
          0xff,
          0x0a,
          0x2d,
          0x2d,
          0x2d,
          0x0a,
        ]),
      );
      // fx folds only ASCII case, so these two are distinct.
      yield* writeSkillFile(
        path.join(workspace, ".fx/skills/accent-upper"),
        "---\nname: \u00c9t\u00e9\n---\n",
      );
      yield* writeSkillFile(
        path.join(workspace, ".fx/skills/accent-lower"),
        "---\nname: \u00e9t\u00e9\n---\n",
      );
      const skills = yield* discoverFxSkills({ cwd: workspace, environment: { HOME: home } });

      assert.deepEqual(
        skills.map((skill) => [skill.name, skill.path]),
        [
          ["été", path.join(workspace, ".fx/skills/accent-lower/SKILL.md")],
          ["Été", path.join(workspace, ".fx/skills/accent-upper/SKILL.md")],
          ["bom-folder", path.join(workspace, ".fx/skills/bom-folder/SKILL.md")],
          ["plain", path.join(workspace, ".fx/skills/plain/SKILL.md")],
          ["replacement", path.join(workspace, ".fx/skills/replacement/SKILL.md")],
          ["review", path.join(workspace, ".fx/skills/review/SKILL.md")],
          ["Review", path.join(workspace, ".claude/skills/review/SKILL.md")],
        ],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads no app's home skill folder, only the shared ~/.agents/skills", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // fx compares real paths, and macOS temp folders sit behind a /private link.
      const home = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fx-skills-home-" }),
      );
      for (const [root, name] of [
        [".fx/skills", "fx"],
        [".claude/skills", "claude"],
        [".codex/skills", "codex"],
        [".config/opencode/skills", "opencode"],
        [".claw/skills", "claw"],
        [".agents/skills", "shared"],
      ] as const) {
        yield* fileSystem.makeDirectory(path.join(home, root, name), { recursive: true });
        yield* fileSystem.writeFileString(
          path.join(home, root, name, "SKILL.md"),
          `---\nname: ${name}\n---\n`,
        );
      }

      yield* fileSystem.makeDirectory(path.join(home, "app"));
      const skills = yield* discoverFxSkills({
        cwd: path.join(home, "app"),
        environment: { HOME: home },
      });

      assert.deepEqual(
        skills.map((skill) => skill.name),
        ["shared"],
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
