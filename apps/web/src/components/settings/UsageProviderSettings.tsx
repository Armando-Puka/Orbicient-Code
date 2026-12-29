import { usageSourceKindLabel, usageSourceName } from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, useGT, useMessages, Var } from "gt-react";
import { LinkIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { Button } from "../ui/button";
import { UsageLimitSourceDialog, type UsageSourceTarget } from "./AddUsageLimitSourceDialog";
import {
  RemoveSettingsItemDialog,
  SettingsItemRow,
  useSaveEnvironmentSettings,
} from "./SettingsItemRow";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Rows that list, add, edit, and remove the places one environment reads usage limits from. */
export function UsageProviderSettings({
  environmentId,
  environmentLabel,
  sources,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const readings = useServerConfigs().get(environmentId)?.usageLimitSources;
  const [editing, setEditing] = useState<UsageSourceTarget | null>(null);
  const [removing, setRemoving] = useState<{
    readonly id: UsageLimitSourceId;
    readonly name: string;
  } | null>(null);

  return (
    <>
      <SettingsSection
        {...searchableSetting("usage-providers")}
        description={gt`Other places to read subscription limits from. They show in Usage → Limits.`}
        headerAction={
          !readOnly ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setEditing({ kind: "http", saved: null })}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>Add HTTP source</T>
            </Button>
          ) : null
        }
      >
        {Object.keys(sources).length === 0 ? (
          <SettingsRow title={gt`No usage sources yet`} />
        ) : null}
        {Object.entries(sources).map(([key, source]) => {
          const id = UsageLimitSourceId.make(key);
          const name = usageSourceName(source);
          const Icon = source.kind === "http" ? LinkIcon : NetworkIcon;
          return (
            <SettingsItemRow
              key={id}
              environmentId={environmentId}
              settingPath={`usageLimitSources.${id}`}
              icon={<Icon aria-hidden />}
              name={name}
              detail={
                <>
                  {usageSourceKindLabel(source.kind, m)} · <bdi dir="ltr">{source.url}</bdi>
                </>
              }
              problem={
                source.enabled ? readings?.find((reading) => reading.id === id)?.error : undefined
              }
              enabled={source.enabled}
              readOnly={readOnly}
              onEnabledChange={(enabled) =>
                updateSettings({ usageLimitSources: { [id]: { ...source, enabled } } })
              }
              onEdit={() => setEditing({ kind: source.kind, saved: { id, source } })}
              onRemove={() => setRemoving({ id, name })}
            />
          );
        })}
      </SettingsSection>
      {editing !== null && !readOnly ? (
        <UsageLimitSourceDialog
          target={editing}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
          // A save that finishes after another dialog opened leaves that one open.
          onClose={() => setEditing((current) => (current === editing ? null : current))}
        />
      ) : null}
      {removing !== null && !readOnly ? (
        <RemoveSettingsItemDialog
          name={removing.name}
          description={
            <T>
              Its limits no longer show in Usage. Any key stored on <Var>{environmentLabel}</Var> is
              deleted.
            </T>
          }
          onRemove={() => saveSettings({ usageLimitSources: { [removing.id]: null } })}
          onClose={() => setRemoving((current) => (current === removing ? null : current))}
        />
      ) : null}
    </>
  );
}
