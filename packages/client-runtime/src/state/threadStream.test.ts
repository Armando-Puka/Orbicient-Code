import {
  EventId,
  ProviderDriverKind,
  type OrchestrationV2ThreadStreamItem,
  type OrchestrationV2TurnItem,
} from "@orbicient/contracts";
import { describe, expect, it } from "vite-plus/test";

import { v2MessageRow, v2Now, v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import {
  applyThreadHistoryPage,
  applyThreadStreamItem,
  initialThreadStreamState,
  type ThreadStreamState,
} from "./threadStream.ts";

const snapshot = (
  extra: Partial<Extract<OrchestrationV2ThreadStreamItem, { kind: "snapshot" }>> = {},
): OrchestrationV2ThreadStreamItem => ({
  kind: "snapshot",
  snapshotSequence: 1,
  projection: v2Projection,
  ...extra,
});

const itemEvent = (
  sequence: number,
  item: OrchestrationV2TurnItem,
): OrchestrationV2ThreadStreamItem => ({
  kind: "event",
  sequence,
  event: {
    id: EventId.make(`event-${sequence}`),
    type: "turn-item.updated",
    threadId: v2ThreadId,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: v2Projection.thread.providerInstanceId,
    occurredAt: v2Now,
    payload: item,
  },
});

const message = (text: string, ordinal: number) => v2MessageRow(text, ordinal).item;

const apply = (
  items: ReadonlyArray<OrchestrationV2ThreadStreamItem>,
  state: ThreadStreamState = initialThreadStreamState,
) => items.reduce(applyThreadStreamItem, state);

const itemIds = (state: ThreadStreamState) =>
  state.projection?.visibleTurnItems.map((row) => row.item.id) ?? [];

describe("applyThreadStreamItem", () => {
  it("builds the thread from the snapshot and applies each later event once", () => {
    const once = apply([snapshot(), itemEvent(2, message("Hi", 1))]);
    expect(itemIds(once)).toEqual(["Hi"]);
    // A replayed or older event changes nothing.
    expect(applyThreadStreamItem(once, itemEvent(2, message("Hi", 1)))).toBe(once);
    expect(applyThreadStreamItem(once, itemEvent(1, message("Older", 1)))).toBe(once);
  });

  it("replaces the thread on a new snapshot, as after a reconnect", () => {
    const before = apply([snapshot(), itemEvent(2, message("Hi", 1))]);
    expect(itemIds(apply([snapshot()], before))).toEqual([]);
  });
});

describe("applyThreadHistoryPage", () => {
  it("merges older pages in front, only for the cursor the thread is at", () => {
    const live = apply([
      snapshot({ historyCursor: "cursor-1", hasMoreHistory: true }),
      itemEvent(2, message("Hi", 2)),
    ]);
    expect(live.historyCursor).toBe("cursor-1");
    const page = (text: string) => ({
      snapshotSequence: 1,
      items: [v2MessageRow(text, 1)],
      nextCursor: null,
      hasMoreHistory: false,
    });
    // A page fetched before a reconnect moved the cursor changes nothing.
    expect(applyThreadHistoryPage(live, "cursor-0", page("Stale"))).toBe(live);
    const merged = applyThreadHistoryPage(live, "cursor-1", page("Earlier"));
    expect(itemIds(merged)).toEqual(["Earlier", "Hi"]);
    expect(merged.historyCursor).toBeNull();
  });
});
