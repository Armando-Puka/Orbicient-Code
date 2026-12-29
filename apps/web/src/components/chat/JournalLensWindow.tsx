import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { JOURNAL_LENS_WINDOW_PREFIX } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  BookOpenTextIcon,
  GripVerticalIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { observeResize } from "~/lib/observeResize";
import { OwnerWindowContext, useOwnerWindow } from "~/lib/ownerWindow";
import { useProject } from "~/state/entities";
import { preparePopoutDocument, revealThreadPopout, threadPopoutWindow } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { PortalContainerContext, usePortalContainer } from "../ui/portal-container";
import { SharedTooltipProvider, SharedTooltipTrigger } from "../ui/shared-tooltip";
import { JournalReports } from "./JournalLens";

const NAME = "Journal Lens";
type Lens = {
  name: string;
  view: Window;
  project: ScopedProjectRef;
  thread: ScopedThreadRef | null;
  dispose: () => void;
};

const useWindows = create<{
  inline: Window | null;
  detached: readonly Lens[];
}>(() => ({ inline: null, detached: [] }));

function closeLens(lens: Lens) {
  if (!useWindows.getState().detached.includes(lens)) return;
  useWindows.setState(({ detached }) => ({ detached: detached.filter((entry) => entry !== lens) }));
  lens.dispose();
  if (!lens.view.closed) lens.view.close();
}

let opened = 0;
async function detach(project: ScopedProjectRef, thread: ScopedThreadRef | null, origin: Window) {
  const name = JOURNAL_LENS_WINDOW_PREFIX + ++opened;
  if (window.desktopBridge) await window.desktopBridge.allowThreadPopout(name);
  if (useWindows.getState().inline !== origin) return;
  const view = window.open("about:blank", name, "popup,width=384,height=476");
  if (!view) throw new Error("Journal Lens");
  try {
    const lens = { name, view, project, thread, dispose: preparePopoutDocument(view, name) };
    view.addEventListener("pagehide", () => closeLens(lens), { once: true });
    useWindows.setState(({ detached }) => ({ inline: null, detached: [...detached, lens] }));
  } catch (error) {
    view.close();
    throw error;
  }
}

function Tool({
  label,
  icon: Icon,
  onClick,
  pressed,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          aria-pressed={pressed}
          data-pressed={pressed || undefined}
          onClick={onClick}
        />
      }
    >
      <Icon className="size-4" />
    </SharedTooltipTrigger>
  );
}

function Contents({ project }: { project: EnvironmentProject }) {
  const view = useOwnerWindow();
  const visible = useSyncExternalStore(
    (notify) => subscribeDocumentActivity(notify, view),
    () => getDocumentActivity(view).visible,
  );
  return visible ? (
    <JournalReports
      key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
      project={project}
    />
  ) : null;
}

function DetachedLens({ lens }: { lens: Lens }) {
  const gt = useGT();
  const navigate = useNavigate();
  const project = useProject(lens.project);
  const [pinned, setPinned] = useState(false);
  const adjust = window.desktopBridge?.adjustJournalLens;
  const move = (action: "left" | "right" | "pin" | "unpin") => {
    void adjust?.({ name: lens.name, action }).then(setPinned);
  };
  const bringBack = async () => {
    const origin = lens.thread && threadPopoutWindow(lens.thread);
    if (origin && lens.thread) {
      revealThreadPopout(lens.thread);
    } else {
      void window.desktopBridge?.revealWindow();
      window.focus();
      if (lens.thread)
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(lens.thread),
        });
    }
    closeLens(lens);
    useWindows.setState({ inline: origin ?? window });
  };
  return createPortal(
    <OwnerWindowContext value={lens.view}>
      <PortalContainerContext value={lens.view.document.body}>
        <SharedTooltipProvider>
          <div className="flex h-dvh flex-col overflow-hidden bg-popover text-xs text-popover-foreground">
            <title>{NAME}</title>
            <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b px-2 select-none max-[352px]:gap-0 wco:pr-(--workspace-native-controls-inset) [body[data-popout-window-buttons]_&]:pl-22">
              <span className="flex-1 truncate px-1 font-semibold">{NAME}</span>
              {adjust && (
                <>
                  <Tool label={gt`Dock left`} icon={PanelLeftIcon} onClick={() => move("left")} />
                  <Tool
                    label={gt`Dock right`}
                    icon={PanelRightIcon}
                    onClick={() => move("right")}
                  />
                  <Tool
                    label={pinned ? gt`Unpin window` : gt`Keep on top`}
                    icon={pinned ? PinOffIcon : PinIcon}
                    pressed={pinned}
                    onClick={() => move(pinned ? "unpin" : "pin")}
                  />
                </>
              )}
              <Tool
                label={gt`Return to chat`}
                icon={ArrowDownLeftIcon}
                onClick={() => void bringBack()}
              />
            </div>
            {project ? (
              <Contents project={project} />
            ) : (
              <p className="p-4">{gt`Project unavailable`}</p>
            )}
          </div>
        </SharedTooltipProvider>
      </PortalContainerContext>
    </OwnerWindowContext>,
    lens.view.document.body,
  );
}

export function JournalLensHost() {
  const detached = useWindows((state) => state.detached);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A detached document cannot outlive the app shell that renders it.
  useEffect(() => {
    const closeAll = () => {
      for (const lens of useWindows.getState().detached) closeLens(lens);
      useWindows.setState({ inline: null });
    };
    window.addEventListener("pagehide", closeAll);
    return () => {
      window.removeEventListener("pagehide", closeAll);
      closeAll();
    };
  }, []);
  return detached.map((lens) => <DetachedLens key={lens.name} lens={lens} />);
}

function InlineLens({
  project,
  onClose,
  onDetach,
}: {
  project: EnvironmentProject;
  onClose: () => void;
  onDetach: () => Promise<void>;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const panel = useRef<HTMLElement>(null);
  const grab = useRef({ x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the movable window inside its host viewport as either resizes.
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const fit = () => {
      const rect = element.getBoundingClientRect();
      element.style.left = Math.max(8, Math.min(rect.x, view.innerWidth - rect.width - 8)) + "px";
      element.style.top = Math.max(42, Math.min(rect.y, view.innerHeight - rect.height - 8)) + "px";
    };
    const stop = observeResize(element, fit);
    view.addEventListener("resize", fit);
    return () => {
      stop();
      view.removeEventListener("resize", fit);
    };
  }, [view]);
  return createPortal(
    <aside
      ref={panel}
      tabIndex={-1}
      role="dialog"
      aria-label={NAME}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
      className="fixed top-12 left-[max(8px,calc(100vw-25rem))] z-40 flex h-[28rem] max-h-[calc(100dvh-56px)] min-h-[min(16rem,calc(100dvh-56px))] w-[24rem] max-w-[calc(100vw-16px)] min-w-[min(20rem,calc(100vw-16px))] resize flex-col overflow-hidden rounded-2xl border bg-popover text-xs text-popover-foreground shadow-xl outline-none [-webkit-app-region:no-drag]"
    >
      <div className="flex shrink-0 items-center gap-1 border-b px-2">
        <div
          className="flex min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 py-3 select-none active:cursor-grabbing"
          onPointerDown={(event) => {
            if (event.button !== 0 || !panel.current) return;
            const rect = panel.current.getBoundingClientRect();
            grab.current = { x: event.clientX - rect.x, y: event.clientY - rect.y };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const el = panel.current;
            if (!el || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            el.style.left =
              Math.max(
                8,
                Math.min(view.innerWidth - el.offsetWidth - 8, event.clientX - grab.current.x),
              ) + "px";
            el.style.top =
              Math.max(
                42,
                Math.min(view.innerHeight - el.offsetHeight - 8, event.clientY - grab.current.y),
              ) + "px";
          }}
        >
          <GripVerticalIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <BookOpenTextIcon className="size-4 text-info-foreground" aria-hidden />
          <h2 className="text-sm font-semibold">{NAME}</h2>
        </div>
        <Tool
          label={gt`Open in a separate window`}
          icon={ArrowUpRightIcon}
          onClick={() => void onDetach().catch(() => setFailed(true))}
        />
        <Tool label={gt`Close`} icon={XIcon} onClick={onClose} />
      </div>
      {failed && (
        <p
          className="px-4 py-2 text-warning-foreground"
          role="alert"
        >{gt`Could not open a separate window. Allow pop-ups and try again.`}</p>
      )}
      <Contents project={project} />
    </aside>,
    usePortalContainer() ?? view.document.body,
  );
}

export function JournalLensControl({
  project,
  threadRef,
}: {
  project: EnvironmentProject;
  threadRef: ScopedThreadRef | null;
}) {
  const view = useOwnerWindow();
  const trigger = useRef<HTMLButtonElement>(null);
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  const detached = useWindows(({ detached }) =>
    detached.find((lens) => scopedProjectKey(lens.project) === scopedProjectKey(projectRef)),
  );
  const open = useWindows((state) => state.inline === view) && !detached;
  const toggle = () => {
    if (detached) {
      if (window.desktopBridge) void window.desktopBridge.revealThreadPopout(detached.name);
      else detached.view.focus();
      return;
    }
    useWindows.setState({ inline: open ? null : view });
  };
  return (
    <>
      <SharedTooltipTrigger
        render={<span className="flex shrink-0 [-webkit-app-region:no-drag]" />}
        label={NAME}
        side="bottom"
        disabled={open}
      >
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-sm"
          aria-label={NAME}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-pressed={open || !!detached || undefined}
          onClick={toggle}
        >
          <BookOpenTextIcon className="size-4" />
        </Button>
      </SharedTooltipTrigger>
      {open && (
        <InlineLens
          project={project}
          onDetach={() => detach(projectRef, threadRef, view)}
          onClose={() => {
            useWindows.setState({ inline: null });
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
