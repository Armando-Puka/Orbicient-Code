import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "@effect/vitest";

import {
  accessSettingTarget,
  type AccessSettingsEnvironment,
  createAccessSettingsAtom,
  createAccessSettingWriter,
} from "./accessSettings.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { scopedSwitch, type SwitchTarget } from "./scopedSwitch.ts";
import { createRuntimeCommand } from "./state/runtime.ts";

const environment = (label: string): AccessSettingsEnvironment["environment"] => ({
  environmentId: EnvironmentId.make(label),
  label,
  machine: "server",
  online: true,
  read: "ready",
  failure: null,
  retrying: false,
  canWrite: true,
  canCreateLink: true,
  lists: null,
  approvalRequired: undefined,
  scopes: [],
});

describe("scopedSwitch", () => {
  const target = (
    label: string,
    on: boolean,
    blocked: SwitchTarget<never>["blocked"] = { on: null, off: null },
  ) => ({ environment: environment(label), on, blocked });
  const names = (list: ReadonlyArray<{ readonly label: string }>) => list.map(({ label }) => label);

  it("is off while environments differ, and then turns on only the others", () => {
    const state = scopedSwitch(
      [target("mac", true), target("mini", true), target("hetzner-1", false)],
      mSource,
    );
    expect(state).toMatchObject({ value: false, note: "Mixed · off on hetzner-1" });
    expect(names(state.writes(true))).toEqual(["hetzner-1"]);
  });

  it("neither writes to nor counts an environment that can't be changed", () => {
    const hostOnly = { on: "Only there", off: null };
    const state = scopedSwitch(
      [target("mac", true), target("hetzner-1", false, hostOnly)],
      mSource,
    );
    expect(state).toMatchObject({
      value: true,
      mixed: false,
      disabled: false,
      note: "Can't change hetzner-1",
      details: "hetzner-1: Only there",
    });
    expect(names(state.writes(false))).toEqual(["mac"]);
    expect(scopedSwitch([target("hetzner-1", false, hostOnly)], mSource)).toMatchObject({
      disabled: true,
      note: "Only there",
      details: null,
    });
  });

  it("gives the reason, not Mixed, when none of the differing environments can be changed", () => {
    const locked = { on: "Locked", off: "Locked" };
    expect(
      scopedSwitch([target("mac", true, locked), target("mini", false, locked)], mSource),
    ).toMatchObject({
      mixed: false,
      disabled: true,
      note: "Locked",
      details: "mac: On\nmini: Off",
    });
  });
});

class CommandError extends Schema.TaggedError<CommandError>()("CommandError", {}) {}

describe("createAccessSettingWriter", () => {
  it.effect("shows a new value from the tap on, and the old one again when it can't be saved", () =>
    Effect.gen(function* () {
      const mini = environment("mini");
      const presentation = (enablePreviewTunnel: boolean) =>
        new Map([
          [
            mini.environmentId,
            {
              serverConfig: {
                environment: { capabilities: { previewTunnelSetting: true } },
                settings: { ...DEFAULT_SERVER_SETTINGS, enablePreviewTunnel },
              },
            } as EnvironmentPresentation,
          ],
        ]);
      const presentationsAtom = Atom.make(presentation(true)).pipe(Atom.keepAlive);
      const settingsAtom = createAccessSettingsAtom({
        accessEnvironmentsAtom: Atom.make([mini]),
        presentationsAtom,
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      let fails = false;
      const { save } = createAccessSettingWriter({
        registry,
        settingsAtom,
        updateSettings: createRuntimeCommand(Atom.runtime(Layer.empty), {
          label: "settings",
          execute: () => (fails ? Effect.fail(new CommandError({})) : Effect.void),
        }),
      });
      const seen: Array<boolean | undefined> = [];
      registry.subscribe(settingsAtom, ([entry]) =>
        seen.push(entry && accessSettingTarget("preview", entry)?.on),
      );

      yield* Effect.promise(() => save("preview", [mini], false));
      registry.set(presentationsAtom, presentation(false));
      expect(new Set(seen)).toEqual(new Set([false]));

      fails = true;
      const outcome = yield* Effect.promise(() => save("preview", [mini], true));
      expect(outcome.failed).toHaveLength(1);
      expect(seen).toContain(true);
      expect(seen.at(-1)).toBe(false);
    }),
  );
});
