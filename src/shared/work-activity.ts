import type { ToolEvent } from "./types.ts";
import { redactMemory } from "./memory.ts";

export const TOOL_LABELS: Readonly<Record<string, string>> = {
  read: "读取电脑文件",
  write: "写入电脑文件",
  edit: "编辑电脑文件",
  ls: "列举电脑目录",
  find: "查找电脑文件",
  grep: "搜索电脑内容",
  powershell: "执行 PowerShell",
  bash: "执行 Bash",
  vault_list: "查看资料",
  vault_search: "查找笔记",
  web_search: "搜索互联网",
  web_sources: "查看网站来源",
  web_source_add: "添加网站来源",
  web_source_remove: "删除网站来源",
  feed_sources: "查找订阅源",
  feed_search: "搜索订阅更新",
  web_fetch: "读取网页",
  vault_tasks: "查看笔记待办",
  task_list: "查看定时任务",
  task_create: "创建定时任务",
  task_cancel: "取消定时任务",
  task_pause: "暂停或恢复任务",
  task_channels: "查看通知渠道",
  weixin_files: "查找可发送文件",
  weixin_send_file: "发送微信文件",
  weixin_save_file: "保存微信原文件",
  vault_read: "阅读笔记",
  graph_query: "查询关系图谱",
  graph_show: "筛选原生关系图谱",
  graph_read: "核对关联笔记",
  note_find: "查找目标笔记",
  note_open: "打开笔记",
  note_attention: "查看关注笔记",
  note_attention_stop: "停止笔记整理",
  markdown_open: "打开协作笔记",
  markdown_write: "写作笔记",
  canvas_open: "打开白板",
  canvas_draw: "绘制白板",
  artifact_create: "生成产物草稿",
  artifact_read: "查看产物草稿",
  vault_create: "新建笔记",
  vault_write: "修改笔记",
  vault_rename: "移动或重命名",
  vault_trash: "移入回收站",
  list_agents: "查看助手",
  create_agent: "创建助手",
  set_assistant_role: "记住工作职责",
  delegate_task: "交给专属助手",
  start_task: "启动后台任务",
  background_status: "查看后台任务",
  background_stop: "停止后台任务",
  start_long_task: "交办长任务",
  save_task_progress: "保存阶段成果",
  task_checklist: "更新任务清单",
  ask_note_task_user: "询问待办细节",
  ask_user: "向你确认细节",
  propose_plan: "提交执行计划",
  request_permission: "申请操作权限",
  conversation_image: "读取聊天图片",
  recall: "查找历史记录",
  memory_search: "检索长期记忆",
  memory_pending: "查看待确认记忆",
  memory_resolve_proposal: "处理记忆建议",
  memory_remember: "保存长期记忆",
  memory_forget: "删除长期记忆",
  memory_dream_run: "安排梦境整理",
  memory_dream_undo: "撤销梦境整理",
  settings_watch_folders: "调整关注目录",
  settings_notification_default: "调整默认通知渠道",
  settings_memory_toggle: "切换长期记忆设置",
  read_skill: "读取技能",
  tool_search: "按需发现服务工具",
  list_skills: "查找技能",
  discover_mcp_tools: "查找 MCP 工具",
  call_mcp_tool: "调用 MCP 工具",
  request_manager: "请求总管处理",
};

export const toolLabel = (name: string) =>
  TOOL_LABELS[name] ??
  (name.startsWith("skill:")
    ? "使用技能 · " + name.slice(6)
    : name.startsWith("mcp_")
      ? "调用工具连接"
      : name);

/** Only public operation arguments; never file bodies or arbitrary tool payloads. */
export function activityInputDetail(name: string, input: unknown) {
  if (!input || typeof input !== "object") return undefined;
  const args = input as Record<string, unknown>;
  if (name === "task_checklist" && Array.isArray(args.items)) {
    const items = args.items as { content?: unknown; status?: unknown }[];
    const done = items.filter((item) => item?.status === "completed").length;
    const active = items.find((item) => item?.status === "in_progress")?.content;
    const summary =
      typeof active === "string" && active.trim()
        ? `${done}/${items.length} · ${active.trim()}`
        : `${done}/${items.length}`;
    return redactMemory(summary).slice(0, 200) || undefined;
  }
  const joinStrings = (first: unknown, second: unknown) => {
    const parts = [first, second]
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim());
    if (!parts.length) return undefined;
    const unique = parts.length === 2 && parts[0] === parts[1] ? [parts[0]] : parts;
    return redactMemory(unique.join("\n")).slice(0, 4000) || undefined;
  };
  if (name === "ask_user" || name === "ask_note_task_user") {
    return joinStrings(args.title, args.question);
  }
  if (name === "propose_plan") {
    return joinStrings(args.title, args.summary);
  }
  if (name === "request_permission") {
    return joinStrings(args.reason, args.target);
  }
  const value = ["bash", "powershell"].includes(name)
    ? args.command
    : (args.path ?? (name === "read_skill" ? args.name : undefined));
  return typeof value === "string"
    ? redactMemory(value).slice(0, 4000) || undefined
    : undefined;
}

export type ActivityState = ToolEvent["status"] | "stopped" | "incomplete";
export function activityState(
  step: ToolEvent,
  activeTask?: string,
  cancelled = false,
): ActivityState {
  if (step.status !== "running") return step.status;
  if (step.taskId === activeTask) return "running";
  return cancelled ? "stopped" : "incomplete";
}
export function activitySummary(
  steps: ToolEvent[],
  activeTask?: string,
  cancelled = false,
) {
  const counts = { read: 0, search: 0, command: 0, write: 0, other: 0 };
  for (const step of steps) {
    if (step.status !== "completed") continue;
    if (["read", "vault_read", "graph_read", "read_skill"].includes(step.name))
      counts.read++;
    else if (
      [
        "find",
        "grep",
        "ls",
        "vault_list",
        "vault_search",
        "note_find",
        "graph_query",
        "tool_search",
        "list_skills",
      ].includes(step.name)
    )
      counts.search++;
    else if (["bash", "powershell"].includes(step.name)) counts.command++;
    else if (
      [
        "write",
        "edit",
        "vault_create",
        "vault_write",
        "vault_rename",
        "markdown_write",
        "canvas_draw",
      ].includes(step.name)
    )
      counts.write++;
    else counts.other++;
  }
  const parts: string[] = [];
  if (counts.read) parts.push(`已读取 ${counts.read} 项资料`);
  if (counts.search) parts.push(`已检索 ${counts.search} 次`);
  if (counts.command) parts.push(`已运行 ${counts.command} 个命令`);
  if (counts.write) parts.push(`已写入 ${counts.write} 次文件`);
  if (counts.other) parts.push(`已完成 ${counts.other} 项操作`);
  const states = steps.map((step) =>
    activityState(step, activeTask, cancelled),
  );
  if (states.includes("failed")) parts.push("有操作失败");
  if (states.includes("stopped")) parts.push("已停止");
  else if (states.includes("incomplete")) parts.push("有操作未完成");
  if (states.includes("running")) parts.push("正在执行");
  return parts.join("，") || "执行记录";
}
