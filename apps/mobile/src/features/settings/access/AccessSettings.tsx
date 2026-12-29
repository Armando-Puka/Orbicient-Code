import { useAtomValue } from "@effect/atom-react";
import {
  ACCESS_SETTINGS,
  type AccessSettingId,
  accessSettingTarget,
  type AccessSettingsEnvironment,
  createAccessSettingsAtom,
  createAccessSettingWriter,
  hasAccessSetting,
  isAccessSettingSaving,
} from "@t3tools/client-runtime/access-settings";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { environmentWriteFailure } from "@t3tools/client-runtime/environment-matrix";
import { scopedSwitch } from "@t3tools/client-runtime/scoped-switch";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";

import type { AppSymbolName } from "../../../components/ui/AppSymbol";
import * as Dialog from "../../../components/ui/Dialog";
import { ScopedSwitchRow } from "../../../components/ui/ScopedSwitchRow";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentPresentations } from "../../../state/presentation";
import { serverEnvironment } from "../../../state/server";
import { SettingsSection } from "../components/SettingsSection";
import { accessEnvironmentsAtom } from "./accessClients";

const settingsAtom = createAccessSettingsAtom({
  accessEnvironmentsAtom,
  presentationsAtom: environmentPresentations.presentationsAtom,
});

const { save: saveSwitch } = createAccessSettingWriter({
  registry: appAtomRegistry,
  settingsAtom,
  updateSettings: serverEnvironment.updateSettings,
});

const ICONS: Record<AccessSettingId, AppSymbolName> = {
  preview: "desktopcomputer",
};

/** The switches of Sharing & access, each written to every environment in view that can take it. */
export function AccessSettingsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
  /** Rows below the switches. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const all = useAtomValue(settingsAtom);
  const settings = all.filter(({ environment }) =>
    props.environments.some(({ environmentId }) => environmentId === environment.environmentId),
  );
  return (
    <SettingsSection separated title={gt`Settings`}>
      {ACCESS_SETTINGS.map(({ id, label, description }) =>
        hasAccessSetting(id, settings) ? (
          <AccessSwitch
            key={id}
            id={id}
            label={messages(label)}
            description={messages(description)}
            settings={settings}
          />
        ) : null,
      )}
      {props.children}
    </SettingsSection>
  );
}

function AccessSwitch(props: {
  readonly id: AccessSettingId;
  readonly label: string;
  readonly description: string;
  readonly settings: ReadonlyArray<AccessSettingsEnvironment>;
}) {
  const messages = useMessages();
  const { id, label, settings } = props;
  const state = scopedSwitch(
    settings.flatMap((entry) => accessSettingTarget(id, entry) ?? []),
    messages,
  );
  const saving = isAccessSettingSaving(id, settings);

  const save = async (environments: ReadonlyArray<AccessEnvironment>, on: boolean) => {
    const outcome = await saveSwitch(id, environments, on);
    const failure = environmentWriteFailure(outcome, messages);
    if (failure === null) return;
    Dialog.alert(failure.title, failure.message, [
      { text: messages(msg("Close")), style: "cancel" },
      {
        text: messages(msg("Try again")),
        onPress: () =>
          void save(
            outcome.failed.map(({ environment }) => environment),
            on,
          ),
      },
    ]);
  };
  return (
    <ScopedSwitchRow
      icon={ICONS[id]}
      label={label}
      description={props.description}
      state={state}
      saving={saving}
      onChange={(on) => void save(state.writes(on), on)}
    />
  );
}
