import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { BlocksIcon, CheckIcon, CircleAlertIcon, ClockIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useThreadStructureValue } from "~/state/entities";
import { ComposerBanner } from "./ComposerBanner";
import { currentSkillEvents, type SkillEvent } from "./skillEvents";
import { saveSkillObservation } from "./skillHistory";

export interface SkillActivityProps {
  commands: boolean;
  run: OrchestrationV2Run;
  items: ThreadStructure["turnItems"];
  skills: readonly ServerProviderSkill[];
  scope: string;
}

const NO_ITEMS: ThreadStructure["turnItems"] = [];
const selectTurnItems = (thread: ThreadStructure | null) => thread?.turnItems ?? NO_ITEMS;

/** Subscribes here, not in the chat view: every tool call replaces the thread's items. */
export function ThreadSkillActivity({
  threadRef,
  ...props
}: Omit<SkillActivityProps, "items"> & { threadRef: ScopedThreadRef | null }) {
  return <SkillActivity {...props} items={useThreadStructureValue(threadRef, selectTurnItems)} />;
}

export function SkillActivity(props: SkillActivityProps) {
  const { status } = props.run;
  const active =
    status === "running" || status === "waiting" || status === "starting" || status === "preparing";
  // A restored, already finished turn should never flash a completion banner or fill history.
  const [visible, setVisible] = useState(active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retire the completion notice after its exit animation
  useEffect(() => {
    if (active || !visible) return;
    const timer = window.setTimeout(() => setVisible(false), 5000);
    return () => window.clearTimeout(timer);
  }, [active, visible]);
  return visible ? <TurnSkills {...props} active={active} /> : null;
}

function TurnSkills({
  run,
  commands,
  items,
  skills,
  scope,
  active,
}: SkillActivityProps & { active: boolean }) {
  const gt = useGT();
  const { events, requested, invoked } = currentSkillEvents(run, items, skills, commands);
  const lastObservation = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize new provider events with device storage, without refilling a cleared history
  useEffect(() => {
    if (!requested.length && !invoked.length) return;
    const observation = { runId: run.id, requested, invoked };
    const signature = JSON.stringify([scope, observation]);
    if (lastObservation.current === signature) return;
    lastObservation.current = signature;
    saveSkillObservation(scope, observation);
  }, [requested, invoked, run.id, scope, lastObservation]);
  if (!events.length) return null;
  return (
    <ComposerBanner.Attachment
      className={
        active
          ? "transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none"
          : "motion-safe:transition-opacity motion-safe:delay-4500 motion-safe:duration-500 motion-safe:opacity-0"
      }
    >
      <ComposerBanner.Root density="comfortable" role="status" aria-label={gt`Skills`}>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <BlocksIcon className="text-chat-skill" />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            <span className="flex max-h-20 flex-wrap items-center gap-x-4 gap-y-1 overflow-y-auto py-1 text-xs">
              {events.map((event) => (
                <ActivityLabel
                  key={event.name}
                  event={event}
                  active={active}
                  runStatus={run.status}
                />
              ))}
            </span>
          </ComposerBanner.Content>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

function ActivityLabel({
  event,
  active,
  runStatus,
}: {
  event: SkillEvent;
  active: boolean;
  runStatus: OrchestrationV2Run["status"];
}) {
  const gt = useGT();
  const { name, kind, status } = event;
  function indication() {
    if (status === "completed")
      return {
        Icon: CheckIcon,
        label: kind === "read" ? gt`Instructions read` : gt`Skill call completed`,
      };
    if (kind === "request") return { Icon: ClockIcon, label: gt`Requested` };
    if (status === "failed" || (!active && runStatus === "failed"))
      return { Icon: CircleAlertIcon, label: gt`Failed`, tone: "text-destructive-foreground" };
    if (status === "cancelled" || status === "interrupted" || !active)
      return { Icon: CircleAlertIcon, label: gt`Stopped`, tone: "text-warning-foreground" };
    if (status !== "running") return { Icon: ClockIcon, label: gt`Pending` };
    return {
      Icon: LoaderCircleIcon,
      label: kind === "read" ? gt`Reading` : gt`Running`,
      tone: "text-info-foreground",
    };
  }
  const { Icon, label, tone = "text-muted-foreground" } = indication();
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${tone}`}>
      <Icon
        className={
          Icon === LoaderCircleIcon
            ? "size-3.5 shrink-0 motion-safe:animate-spin"
            : "size-3.5 shrink-0"
        }
        style={{ animationIterationCount: 1, animationTimingFunction: "steps(6)" }}
      />
      <span className="min-w-0 font-medium wrap-anywhere text-chat-skill">{name}</span>
      <span className="shrink-0">{label}</span>
    </span>
  );
}
