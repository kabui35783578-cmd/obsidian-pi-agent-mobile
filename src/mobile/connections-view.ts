import { Notice, Platform, setIcon, type App } from "obsidian";
import { iconButton } from "../plugin/ui-elements.ts";
import { LIMIT, SHORTCUT_NAME, type ReminderBridge } from "./reminder-bridge.ts";

type Tabs = { chat: HTMLButtonElement; make: HTMLButtonElement };

export class PhoneConnections {
  private screen?: HTMLElement;
  private body?: HTMLElement;
  private unsubscribe?: () => void;
  private guide = false;

  constructor(
    private root: HTMLElement, private app: App, private bridge: ReminderBridge,
    private tabs: Tabs,
  ) {}

  get isOpen() { return Boolean(this.screen); }

  open() {
    if (this.screen) return;
    this.root.addClass("is-make-open");
    this.tabs.chat.removeAttribute("aria-current");
    this.tabs.make.setAttribute("aria-current", "page");
    const screen = this.screen = this.root.createDiv({ cls: "pi-phone-today-screen pi-phone-connections" });
    const header = screen.createDiv({ cls: "pi-phone-today-header" });
    const back = iconButton(header, "chevron-left", "返回聊天", () => this.close(), "pi-phone-round");
    header.createEl("h1", { text: "连接应用" });
    this.body = screen.createDiv({ cls: "pi-phone-today-body" });
    this.unsubscribe = this.bridge.subscribe(() => {
      if (this.bridge.titles && !this.bridge.message) this.guide = false;
      this.render();
    });
    this.render();
    back.focus({ preventScroll: true });
  }

  close(focus = true) {
    if (!this.screen) return;
    this.unsubscribe?.();
    this.screen.remove();
    this.screen = this.body = undefined;
    this.root.removeClass("is-make-open");
    this.tabs.make.removeAttribute("aria-current");
    this.tabs.chat.setAttribute("aria-current", "page");
    if (focus) this.tabs.chat.focus({ preventScroll: true });
  }

  private render() {
    const body = this.body;
    if (!body) return;
    body.empty();
    body.scrollTop = 0;
    const bridge = this.bridge;
    const ios = Platform.isIosApp;
    const button = (parent: HTMLElement, text: string, run: () => void, cls = "") => {
      const el = parent.createEl("button", { text, cls, attr: { type: "button" } });
      el.addEventListener("click", run);
      return el;
    };
    const run = () => {
      const url = bridge.start(this.app.vault.getName());
      if (!url) return;
      try { window.open(url, "_blank"); }
      catch { bridge.cancel("无法打开快捷指令，请检查是否已安装。"); }
    };
    const group = body.createDiv({ cls: "pi-connect-card" });
    const row = group.createDiv({ cls: "pi-connect-row" });
    const icon = row.createSpan({ cls: "pi-connect-icon", attr: { "aria-hidden": "true" } });
    for (let i = 0; i < 3; i++) icon.createSpan();
    const name = row.createDiv();
    name.createEl("strong", { text: "提醒事项" });
    name.createEl("small", { text: !ios ? "仅限 iPhone 或 iPad" : bridge.waiting ? "等待快捷指令返回…"
      : bridge.message ? "上次读取未完成" : bridge.titles ? "已连接 · 手动刷新" : bridge.verified ? "已设置 · 等待读取" : "通过苹果快捷指令读取" });
    if (!ios) return;
    if (bridge.waiting) {
      button(row, "取消", () => bridge.cancel());
    } else if (bridge.verified) {
      button(row, "刷新", run, "pi-connect-primary");
    } else {
      button(row, this.guide ? "收起" : "连接", () => { this.guide = !this.guide; this.render(); }, "pi-connect-primary");
    }

    if (bridge.message) group.createEl("p", { text: bridge.message, attr: { role: "status" } });
    const links = group.createDiv({ cls: "pi-connect-links" });
    if (!bridge.waiting && (bridge.verified || bridge.message)) {
      button(links, this.guide ? "收起说明" : "设置说明", () => { this.guide = !this.guide; this.render(); });
      if (!bridge.verified) button(links, "重试", run);
    }
    if (bridge.verified) button(links, "断开连接", () => {
      this.guide = false;
      bridge.disconnect();
      new Notice("已清除 Obot 的连接记录。快捷指令和系统权限可在 iPhone 上另行管理。");
    });

    if (bridge.waiting) {
      body.createEl("p", { text: "请在快捷指令中允许读取提醒事项，并允许返回 Obsidian。若没有跳转，请取消后检查设置。" });
    } else if (this.guide) {
      const guide = body.createDiv({ cls: "pi-connect-card" });
      guide.createEl("strong", { text: "首次设置" });
      const steps = guide.createEl("ol");
      steps.createEl("li", { text: "新建快捷指令，命名为「" + SHORTCUT_NAME + "」。" });
      steps.createEl("li", { text: "添加「查找提醒事项」，筛选未完成，打开限制，设为 " + LIMIT + " 项。" });
      steps.createEl("li", { text: "添加「合并文本」，选择上一步的提醒事项变量，点变量选择「标题」，分隔符选「新行」。" });
      steps.createEl("li", { text: "最后添加「文本」。第一行输入 OBOT，第二行插入上一步的合并文本变量。保存后回这里验证。" });
      const tools = guide.createDiv({ cls: "pi-connect-links" });
      button(tools, "复制名称", async () => {
        try { await navigator.clipboard.writeText(SHORTCUT_NAME); new Notice("已复制快捷指令名称"); }
        catch { new Notice("请手动输入 " + SHORTCUT_NAME); }
      });
      button(tools, "新建快捷指令", () => {
        try { window.open("shortcuts://create-shortcut", "_blank"); }
        catch { new Notice("请打开苹果快捷指令，点右上角的加号。"); }
      });
      button(guide, "验证连接", run, "pi-connect-primary pi-connect-verify");
    }
    if (bridge.verified && bridge.titles) {
      body.createEl("h2", { text: "未完成 · " + bridge.titles.length });
      const list = body.createDiv({ cls: "pi-connect-card pi-connect-items" });
      if (!bridge.titles.length) list.createEl("p", { text: "本次没有返回未完成的提醒。" });
      for (const title of bridge.titles) {
        const item = list.createDiv();
        setIcon(item.createSpan({ attr: { "aria-hidden": "true" } }), "circle");
        item.createSpan({ text: title });
      }
      const time = new Date(bridge.verified).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      body.createEl("p", { text: "上次读取 " + time });
    } else if (bridge.verified) {
      body.createEl("p", { text: "点「刷新」重新读取，提醒内容不会保存在插件中。" });
    }
    body.createEl("p", { text: "仅读取最多 " + LIMIT + " 条未完成提醒的标题。仅在本机显示，不发给电脑或 AI。" });
  }
}
