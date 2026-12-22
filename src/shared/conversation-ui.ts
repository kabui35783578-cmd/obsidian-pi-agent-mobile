import type { Conversation, ConversationSummary, ToolEvent } from "./types.ts";

export function recentCloudChats(items: ConversationSummary[], query = "") {
  const search = query.trim().toLocaleLowerCase();
  return items.filter(item =>
    !item.archive && !item.background && !item.execution && !item.parent &&
    item.source !== "delegation" && item.messageCount > 0 &&
    (!search || [item.title, item.preview].some(value => value?.toLocaleLowerCase().includes(search)))
  ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function latestByAgent(items: ConversationSummary[]) {
  const latest = new Map<string, ConversationSummary>();
  for (const item of items) {
    if (item.archive || !item.messageCount) continue;
    const previous = latest.get(item.agentId);
    if (!previous || item.updatedAt > previous.updatedAt)
      latest.set(item.agentId, item);
  }
  return latest;
}

/** Put one disclosure after a reply, including the operations between its progress messages. */
export function chatActivityGroups(conversation: Conversation, running: boolean, offset = 0) {
  const { messages, events, delegations } = conversation;
  const anchors = new Map<number, number>();
  let anchor = running ? undefined : offset + messages.length - 1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const index = offset + i;
    if (message.role !== "user" && !message.kind) anchor = index;
    if (anchor !== undefined) anchors.set(index, anchor);
    if (message.role === "user") anchor = index - 1;
  }

  const delegated = new Set(delegations?.map((record) => record.messageIndex));
  const groups = new Map<number | undefined, ToolEvent[]>();
  for (const event of events) {
    const index = event.messageIndex;
    if (index !== undefined && delegated.has(index) &&
        (["delegate_task", "request_manager", "start_task", "start_long_task"].includes(event.name) ||
          event.name.startsWith("delegate:"))) continue;
    const valid = index !== undefined && Number.isSafeInteger(index) && index >= 0;
    const target = valid ? anchors.get(index) : undefined;
    if (valid && target === undefined) continue;
    const group = groups.get(target);
    if (group) group.push(event);
    else groups.set(target, [event]);
  }
  for (const [key, group] of groups) {
    const steps = toolSteps(group);
    if (steps.length) groups.set(key, steps);
    else groups.delete(key);
  }
  return groups;
}

/** Prefer SDK call IDs; older histories retain the nested same-name fallback. */
export function toolSteps(events: ToolEvent[]) {
  const steps: ToolEvent[] = [];
  const pending = new Map<string, number[]>();
  const calls = new Map<string, number>();
  for (const event of events) {
    // Queue bookkeeping is not a user-facing work step, including in old chats.
    if (event.name === "消息排队" && event.toolCallId?.startsWith("queue:"))
      continue;
    if (event.toolCallId) {
      const key = JSON.stringify([event.taskId, event.toolCallId]);
      const index = calls.get(key);
      if (index === undefined) {
        calls.set(key, steps.length);
        steps.push(event);
      } else steps[index] = event;
      continue;
    }
    const key = JSON.stringify([event.taskId, event.name, event.messageIndex]);
    const stack = pending.get(key);
    if (event.status !== "running" && stack?.length)
      steps[stack.pop()!] = event;
    else {
      if (event.status === "running") {
        if (stack) stack.push(steps.length);
        else pending.set(key, [steps.length]);
      }
      steps.push(event);
    }
  }
  return steps;
}
