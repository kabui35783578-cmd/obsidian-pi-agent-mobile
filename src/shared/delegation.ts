import { WORK_STATE_LABEL } from "./long-work.ts";
import type { ChatMessage, Conversation, DelegationRecord } from "./types.ts";

/** Whether a record represents same-agent execution / long-work rather than cross-agent chat. */
export function isSelfExecutionDelegation(
  record: Pick<DelegationRecord, "fromAgentId" | "toAgentId" | "longWork">,
): boolean {
  return Boolean(record.longWork) || record.fromAgentId === record.toAgentId;
}

/** Format the collapsed delegation/execution pill label and whether to show the peer badge. */
export function delegationFoldedLabel(
  record: Pick<DelegationRecord, "fromAgentId" | "toAgentId" | "longWork" | "messageCount">,
  viewerAgentId?: string,
): { text: string; showPeer: boolean } {
  if (record.longWork) {
    return {
      text: WORK_STATE_LABEL[record.longWork.state] + " · 查看执行记录",
      showPeer: false,
    };
  }
  if (isSelfExecutionDelegation(record)) {
    const text =
      Number.isSafeInteger(record.messageCount) && record.messageCount! > 0
        ? `后台执行记录 · ${record.messageCount} 条`
        : "后台执行记录";
    return { text, showPeer: false };
  }
  const incoming = viewerAgentId === record.toAgentId;
  const text =
    Number.isSafeInteger(record.messageCount) && record.messageCount! >= 0
      ? `${record.messageCount} 条消息${incoming ? "往来" : "来自"}：`
      : incoming
        ? "消息往来："
        : "消息来自：";
  return { text, showPeer: true };
}

/** Classify sender presentation inside the execution/collaboration transcript modal. */
export function delegationModalMessageKind(
  role: ChatMessage["role"],
  record: Pick<DelegationRecord, "fromAgentId" | "toAgentId" | "longWork">,
): "system" | "task" | "from" | "to" {
  if (role === "system") return "system";
  if (role === "user") return isSelfExecutionDelegation(record) ? "task" : "from";
  return "to";
}

/** A received exchange remains in its first assigned chat, never an older one. */
export function receiptOwner(existing: string | undefined, conversationId: string, startedAt: string, receiptAt: string) {
  if (existing) return existing;
  const start = Date.parse(startedAt), at = Date.parse(receiptAt);
  return Number.isFinite(start) && Number.isFinite(at) && at >= start ? conversationId : undefined;
}

/** Finished receipts follow the visible answer of their own turn. */
export function delegationAnchor(
  record: DelegationRecord,
  messages: ChatMessage[],
) {
  let anchor = record.messageIndex;
  if(!Number.isSafeInteger(anchor)||anchor<0||anchor>=messages.length)return anchor;
  if (["queued", "running"].includes(record.status)) return anchor;
  for (
    let i = anchor + 1;
    i < messages.length && messages[i].role !== "user";
    i++
  )
    if (messages[i].kind === "progress") break;
    else if (messages[i].role === "assistant") anchor = i;
  return anchor;
}

/** Public task names are supplied separately; never derive them from a prompt. */
export function delegationTitle(summary?: string) {
  return summary?.replace(/\s+/g, " ").trim().slice(0, 80) || "处理协作任务";
}

export function isDelegationMessage(
  message: ChatMessage,
  conversation: Pick<Conversation, "source" | "parent">,
  index: number,
) {
  return (
    message.kind === "delegation" ||
    (index === 0 &&
      conversation.source === "delegation" &&
      !!conversation.parent &&
      message.role === "user")
  );
}

/** Place received collaboration records among chat messages by their displayed time. */
export function receiptPositions(messages: ChatMessage[], records: DelegationRecord[]) {
  return [...records]
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.conversationId.localeCompare(b.conversationId))
    .map((record) => {
      const time = Date.parse(record.updatedAt);
      const index = Number.isFinite(time)
        ? messages.findIndex((message) => {
            const at = Date.parse(message.at);
            return Number.isFinite(at) && at > time;
          })
        : -1;
      return { record, index: index < 0 ? messages.length : index };
    });
}
