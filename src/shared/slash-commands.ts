/** Portable command catalogue shared by desktop, phone and the runner. */
export const SLASH_COMMANDS = [
  {
    name: "open",
    label: "打开文件",
    description: "选择最近文件，或输入 /open 标题或完整路径；不调用模型",
  },
  { name: "new", label: "新聊天", description: "开始一段独立对话" },
  {
    name: "history",
    label: "聊天历史",
    description: "打开已有对话或继续任务",
  },
  {
    name: "model",
    label: "切换模型",
    description: "仅用于当前对话，可调整思考强度",
  },
  {
    name: "skills",
    label: "使用技能",
    description: "选择此助手已启用的技能",
  },
  {
    name: "tasks",
    label: "任务",
    description: "查看定时任务、关注目录与后台状态",
  },
  {
    name: "stop",
    label: "停止任务",
    description: "停止当前任务；/stop 任务ID 停止指定后台任务",
  },
  { name: "help", label: "命令帮助", description: "查看可用命令和使用方法" },
] as const;
export interface SlashCommand {
  name: string;
  args: string;
}
export function parseSlash(text: string): SlashCommand | undefined {
  if (text.trim() === "/") return { name: "help", args: "" };
  const match = text.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
  return match
    ? { name: match[1].toLowerCase(), args: match[2]?.trim() ?? "" }
    : undefined;
}
export function commandMatches(text: string) {
  if (!/^\/[^\s]*$/.test(text)) return [];
  const query = text.slice(1).toLowerCase();
  return SLASH_COMMANDS.filter(
    (command) =>
      command.name.startsWith(query) || command.label.includes(query),
  );
}
export const commandHelp = () =>
  SLASH_COMMANDS.map((c) => `/${c.name} — ${c.label}：${c.description}`).join(
    "\n",
  ) +
  "\n更多命令：/plan 先出计划再执行 · /thinking 调整思考强度（支持 off 极速） · /compact 压缩上下文 · /name 重命名对话 · /copy 复制回答 · /session 对话信息 · /status 后台任务 · /settings 设置 · /pi 扩展命令\n/skill:技能名 任务内容 — 指定已授权技能。命令不经过模型猜测执行；未接入的命令会明确提示。";
export const thinkingLabel = (level: string) =>
  ({
    off: "关闭 / 极速",
    minimal: "极轻",
    low: "低",
    medium: "标准",
    high: "高",
    xhigh: "极高",
    max: "最高",
  })[level] ?? level;
export interface CommandOptions {
  notes?: { path: string; title: string }[];
  current?: string;
  models?: { id: string; name: string }[];
  levels?: string[];
  skills?: { name: string; description: string }[];
}
