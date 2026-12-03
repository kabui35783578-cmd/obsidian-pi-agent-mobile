import type { ChatMessage } from "./types.ts";

export interface ChatStageCommit {
  index: number;
  message: ChatMessage;
}

/** A stage can be appended only when the current history page reaches its exact index. */
export function acceptChatStage(
  page: { messages: ChatMessage[]; messageOffset?: number; totalMessages?: number },
  stage: ChatStageCommit,
): "appended" | "known" | "gap" | "invalid" {
  const { index, message } = stage;
  if (!Number.isSafeInteger(index) || index < 0 || message?.role !== "assistant" ||
      message.kind !== "progress" || typeof message.text !== "string" || !message.text.trim())
    return "invalid";
  const local = index - (page.messageOffset ?? 0);
  if (local < 0) return "known";
  if (local < page.messages.length) {
    const old = page.messages[local];
    return old.kind === "progress" && old.text === message.text && old.at === message.at ? "known" : "gap";
  }
  if (local !== page.messages.length) return "gap";
  page.messages.push(message);
  if (page.totalMessages !== undefined) page.totalMessages = Math.max(page.totalMessages, index + 1);
  return "appended";
}
