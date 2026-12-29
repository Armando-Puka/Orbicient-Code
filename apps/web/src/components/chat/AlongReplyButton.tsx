import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { LegendListRef } from "@legendapp/list/react";
import { useGT } from "gt-react";
import { Volume2Icon } from "lucide-react";
import { readAlong } from "~/lib/along";
import { Button } from "../ui/button";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

async function readTurnReply(list: LegendListRef | null, replyId: MessageId) {
  const viewport = list?.getScrollableNode();
  if (!list || !viewport) return;
  const findReply = () =>
    viewport.querySelector<HTMLElement>(
      `[data-assistant-citation-source="${CSS.escape(replyId)}"]`,
    );
  let reply = findReply();
  if (!reply) {
    // Expanded work can put the answer outside the virtualized window.
    const rows = list.getState().data as ReadonlyArray<MessagesTimelineRow>;
    const index = rows.findIndex((row) => row.kind === "message" && row.message.id === replyId);
    if (index < 0) return;
    await list.scrollToIndex({ index, animated: false, viewPosition: 0 });
    reply = findReply();
  }
  if (reply?.isConnected) readAlong(reply);
}

/** Reads a turn's reply with Along from its work summary row. Needs an `@container` parent. */
export function AlongReplyButton({
  replyId,
  listRef,
}: {
  replyId: MessageId;
  listRef: React.RefObject<LegendListRef | null>;
}) {
  const gt = useGT();
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="xs"
      aria-label={gt`Read reply`}
      title={gt`Read reply`}
      onClick={() => void readTurnReply(listRef.current, replyId)}
    >
      <Volume2Icon aria-hidden="true" />
      <span className="hidden @min-[24rem]:inline">{gt`Read reply`}</span>
    </Button>
  );
}
