import {
  parseSlash,
  commandHelp,
  type CommandOptions,
} from "../shared/slash-commands.ts";
import { type CommandChoice, SlashMenu } from "./slash-menu.ts";

interface CommandUI {
  menu: SlashMenu;
  current(): boolean;
  consume(execution: string): void;
  options(kind: string): Promise<CommandOptions>;
  history(): Promise<CommandChoice[]>;
  resume(id: string): Promise<void>;
  execute(text: string): Promise<string | void>;
  feedback(text: string): void;
  local(name: string): Promise<void> | void;
  input(text: string): void;
}
/** Selection applies controls immediately. Only skills/text arguments enter the draft. */
export async function handleSlashUI(
  text: string,
  ui: CommandUI,
): Promise<boolean> {
  const command = parseSlash(text);
  if (!command || command.name.startsWith("skill:")) return false;
  const { name, args } = command;
  if (name === "help") {
    ui.consume(text);
    ui.menu.info("聊天命令", commandHelp());
    return true;
  }
  if ((name === "resume" || name === "history") && !args) {
    const id = await ui.menu.choose("聊天历史", ui.history);
    if (id && ui.current()) {
      ui.consume(text);
      await ui.resume(id);
    }
    return true;
  }
  if (
    ["new", "settings", "tasks", "copy", "stop"].includes(name) &&
    !(name === "stop" && args)
  ) {
    if (args) throw Error("用法：/" + name);
    ui.consume(text);
    await ui.local(name);
    return true;
  }
  if (name === "skills" && !args) {
    const value = await ui.menu.choose("使用技能", async () => {
      const { skills = [] } = await ui.options("skills");
      return skills.map((s) => ({
        label: s.name,
        description: s.description,
        value: s.name,
      }));
    });
    if (value && ui.current()) ui.input("/skill:" + value + " ");
    return true;
  }
  let execution = text;
  if (name === "open" && !args) {
    const value = await ui.menu.choose("最近文件", async () => {
      const { notes = [] } = await ui.options("open");
      return [
        ...notes.map((note) => ({
          label: note.title,
          description: note.path,
          value: note.path,
        })),
        { label: "输入标题或路径…", value: ":type" },
      ];
    });
    if (!value || !ui.current()) return true;
    if (value === ":type") {
      ui.input("/open ");
      ui.menu.hint("打开笔记", "输入笔记标题或库内完整路径，按 Enter 打开。");
      return true;
    }
    execution = "/open " + value;
  }
  if ((name === "model" || name === "thinking") && !args) {
    const value = await ui.menu.choose(
      name === "model" ? "切换模型" : "思考程度",
      async () => {
        const options = await ui.options(name);
        const rows =
          name === "model"
            ? [
                {
                  label: "跟随助手设置",
                  value: "inherit",
                  description: "当前对话使用助手及全局设置的模型",
                },
                ...(options.models ?? []).map((m) => ({
                  label: m.name,
                  description: m.id === m.name ? undefined : m.id,
                  value: m.id,
                })),
              ]
            : (options.levels ?? []).map((level) => ({
                label:
                  (
                    {
                      off: "关闭",
                      minimal: "最少",
                      low: "较少",
                      medium: "标准",
                      high: "深入",
                      xhigh: "更深入",
                      max: "最高",
                    } as Record<string, string>
                  )[level] ?? level,
                description: level,
                value: level,
              }));
        return rows.map((row) => ({
          ...row,
          current: row.value === options.current,
        }));
      },
    );
    if (!value || !ui.current()) return true;
    execution = "/" + name + " " + value;
  }
  if (name === "name" && !args) {
    ui.input("/name ");
    ui.menu.hint("重命名对话", "输入新名称，按 Enter 或发送保存。");
    return true;
  }
  if (name === "plan") {
    if (!args) {
      ui.input("/plan ");
      ui.menu.hint(
        "先制定计划再执行",
        "输入任务目标，助手会先只读调研并给出计划，由你批准后再开始修改。",
      );
      return true;
    }
    return false;
  }
  if (
    ![
      "model",
      "thinking",
      "compact",
      "name",
      "session",
      "status",
      "stop",
      "work",
      "continue",
      "open",
      "pi",
    ].includes(name)
  )
    throw Error(
      "未接入的命令：/" + name + "。输入 /help 查看可用命令；没有发送给模型。",
    );
  if (name === "session" && args) throw Error("用法：/session");
  if (!ui.current()) return true;
  ui.consume(execution);
  const result = await ui.execute(execution);
  if (!ui.current()) return true;
  if (name === "pi" && !args && result) {
    const rows = result.split("\n").flatMap((line): CommandChoice[] => {
      const match = line.match(/^\/pi\s+(\S+)(?:\s+—\s+(.+))?$/);
      return match
        ? [{ value: match[1], label: "/pi " + match[1], description: match[2] }]
        : [];
    });
    if (rows.length) {
      const selected = await ui.menu.choose("扩展命令", async () => rows);
      if (!selected || !ui.current()) return true;
      const output = await ui.execute("/pi " + selected);
      if (ui.current())
        ui.menu.info("扩展命令", output || "命令没有返回可显示的结果。");
      return true;
    }
  }
  if ((name === "session" || name === "pi" || name === "status") && result)
    ui.menu.info(
      name === "pi"
        ? "扩展命令"
        : name === "status"
          ? "后台任务"
          : "当前对话",
      result,
    );
  else {
    ui.menu.close();
    ui.feedback(result || "已提交到电脑，执行结果会显示在对话中。");
  }
  return true;
}
