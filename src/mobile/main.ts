import {
  Plugin,
  PluginSettingTab,
  Setting,
  setIcon,
  Notice,
  requestUrl,
  TFile,
  Platform,
  type WorkspaceLeaf,
} from "obsidian";
import { ReminderBridge, REMINDER_ACTION } from "./reminder-bridge.ts";
import { PhoneSheet } from "./sheet.ts";
import { MobileClient } from "./client.ts";
import { MobileChatView, MOBILE_VIEW } from "./view.ts";
import { installSwipeNavigation } from "./swipe-navigation.ts";
import {
  decodePairCode,
  type RemoteCredential,
} from "../shared/mobile-wire.ts";
import { readContacts, saveContacts } from "./contact-cache.ts";

import {readPairing, savePairing, removePairing, type Target} from "./pairings.ts";
const AUTO_OPEN_KEY = "pi-agent-mobile-auto-open";
export default class MobilePlugin extends Plugin {
  client = new MobileClient(async (url, envelope) => {
    const response = await requestUrl({
      url,
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify(envelope),
      throw: false,
    });
    if (response.status !== 200)
      throw Error(
        response.status === 401
          ? "设备未授权或已撤销，请重新配对"
          : "连接失败（HTTP " + response.status + "）",
      );
    return response.json;
  });
  reminders!: ReminderBridge;
  lastNote?: TFile;
  autoOpen() {
    return this.app.loadLocalStorage(AUTO_OPEN_KEY) === true;
  }
  setAutoOpen(value: boolean) {
    this.app.saveLocalStorage(AUTO_OPEN_KEY, value);
  }
  syncMobileChrome() {
    const active =
      (Platform.isMobile || document.body.classList.contains("is-mobile")) &&
      this.app.workspace.activeLeaf?.view.getViewType() === MOBILE_VIEW;
    document.body.classList.toggle("pi-phone-active", active);
    if (active) {
      for (const drawer of [this.app.workspace.leftSplit, this.app.workspace.rightSplit])
        if (!drawer.collapsed) drawer.collapse();
    }
  }
  async leaveChat() {
    let target: WorkspaceLeaf | undefined;
    this.app.workspace.iterateRootLeaves((leaf) => {
      if (leaf.view.getViewType() !== MOBILE_VIEW) target ??= leaf;
    });
    if (!target) {
      target = this.app.workspace.getLeaf("tab");
      if (this.lastNote) await target.openFile(this.lastNote);
      else await target.setViewState({ type: "empty", active: true });
    }
    await this.app.workspace.revealLeaf(target);
    this.app.workspace.setActiveLeaf(target, { focus: true });
    this.syncMobileChrome();
  }
  async onload() {
    // Read the local pairing synchronously before Obsidian can restore the view.
    // The network handshake runs independently of view creation.
    void this.restore().catch((error) => new Notice(String(error)));
    this.reminders = new ReminderBridge(this.app);
    this.registerView(MOBILE_VIEW, (leaf) => new MobileChatView(leaf, this));
    this.register(installSwipeNavigation(
      window,
      () => (Platform.isMobile || document.body.classList.contains("is-mobile")) &&
        this.app.workspace.activeLeaf?.view.getViewType() === MOBILE_VIEW,
      () => {
        const view = this.app.workspace.activeLeaf?.view;
        if (view instanceof MobileChatView) view.navigateBack();
      },
    ));
    this.addRibbonIcon(
      "messages-square",
      "Obot · 助手",
      () => void this.openChat(),
    );
    this.addCommand({
      id: "open-mobile-chat",
      name: "打开助手",
      callback: () => void this.openChat(),
    });
    this.addCommand({
      id: "pair-mobile",
      name: "与电脑或云端配对",
      callback: () => new PairPhoneModal(this).open(),
    });
    this.addSettingTab(new PhoneSettings(this.app, this));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () =>
        this.syncMobileChrome(),
      ),
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.syncMobileChrome()),
    );
    this.register(() => document.body.classList.remove("pi-phone-active"));
    this.register(() => this.reminders.dispose());
    this.registerObsidianProtocolHandler(REMINDER_ACTION, (params) => {
      if (!Platform.isIosApp) return;
      const { nonce, status, result } = params;
      if (this.reminders.receive({ nonce, status, result }) &&
          !this.app.workspace.getLeavesOfType(MOBILE_VIEW).some(leaf =>
            leaf.view instanceof MobileChatView && leaf.view.connectionsOpen)) {
        new Notice("请回到 Obot 的 Make 查看提醒事项连接结果");
      }
    });
    this.registerObsidianProtocolHandler("pi-agent-pair", (params) => {
      if (params.code) new PairPhoneModal(this, params.code).open();
    });
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (file?.extension === "md") this.lastNote = file;
      }),
    );
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.hidden) this.client.pause();
      else if (this.client.credential) {
        this.client.resume();
        void this.refreshDescription().catch(() => {});
      }
    });
    this.registerDomEvent(window, "online", () => {
      this.client.resume();
    });
    this.registerDomEvent(window, "offline", () => {
      this.client.pause();
    });
    this.register(() => {
      this.client.close();
      this.client.credential = undefined;
    });
    this.app.workspace.onLayoutReady(() => {
      this.syncMobileChrome();
      // Obsidian may restore the chat as the active tab from its saved layout.
      if ((Platform.isMobile || document.body.classList.contains("is-mobile")) && this.autoOpen())
        void this.openChat();
      else if (this.app.workspace.activeLeaf?.view.getViewType() === MOBILE_VIEW)
        void this.leaveChat();
    });
  }
  private async restore() {
    const value = this.app.secretStorage && readPairing(this.app.secretStorage);
    if (value) {
      this.client.credential = value;
      try {
        await this.client.connect(value);
      } catch {
        if (this.client.credential === value && !document.hidden) this.client.resume();
        return;
      }
      // Seed the first launch even when the directory has not been opened yet.
      const agents = this.client.description?.agents;
      if (this.client.credential === value && Array.isArray(agents) && !readContacts(this.app, value).length)
        saveContacts(this.app, value, agents);
    }
  }
  async pair(code: string, name: string) {
    if (!this.app.secretStorage)
      throw Error("请升级到 Obsidian 1.11.4 或更新版本");
    // Validate before making any network request. A successful pairing never
    // writes the device key to synced plugin data.json.
    decodePairCode(code);
    await this.changeTarget(() => this.client.pair(code, name));
  }
  private switching = false;
  get target(): Target {
    return (this.client.description?.cloud ?? ((this.client.credential as {target?:Target})?.target === "cloud"))
      ? "cloud" : "desktop";
  }
  async selectTarget(target:Target) {
    if (this.client.credential && this.target === target) return;
    const credential = readPairing(this.app.secretStorage, target);
    if (!credential) {
      new PairPhoneModal(this).open();
      return;
    }
    await this.changeTarget(async () => credential, target);
  }
  private async changeTarget(get:()=>Promise<RemoteCredential>, expected?:Target) {
    if (this.switching) throw Error("连接切换中，请稍候");
    this.switching = true;
    const previous = this.client.credential;
    const storage = this.app.secretStorage;
    try {
      if (previous) savePairing(storage, previous, this.target, false);
      const credential = await get();
      if (previous !== this.client.credential) throw Error("连接已变化");
      this.reminders.disconnect();
      if (previous && this.client.description?.agents)
        saveContacts(this.app, previous, this.client.description.agents);
      for (const leaf of this.app.workspace.getLeavesOfType(MOBILE_VIEW)) leaf.detach();
      try {
        const info = await this.client.connect(credential);
        const target = info.cloud === true ? "cloud" : "desktop";
        if (expected && expected !== target) throw Error("连接类型已变化，请重新配对");
        savePairing(storage, credential, target);
      } catch (error) {
        this.client.pause();
        this.client.credential = previous;
        this.client.description = undefined;
        this.client.connected = false;
        if (previous) {
          void this.client.connect(previous).catch(() => {});
          await this.openChat();
        }
        throw error;
      }
      await this.openChat();
    } finally { this.switching = false; }
  }
  async refreshDescription() {
    const credential = this.client.credential;
    const description = await this.client.call("host.describe");
    if (credential !== this.client.credential || description.hostId !== credential?.hostId)
      throw Error("服务身份已变化，请重新配对");
    this.client.description = description;
    for (const leaf of this.app.workspace.getLeavesOfType(MOBILE_VIEW)) {
      if (leaf.view instanceof MobileChatView) leaf.view.refreshAvatars();
    }
    return description;
  }
  forget() {
    if (this.switching) return;
    this.reminders.disconnect();
    saveContacts(this.app, this.client.credential);
    this.client.close();
    removePairing(this.app.secretStorage, this.target);
    this.client.credential = undefined;
    this.client.description = undefined;
    this.client.status = "尚未连接";
    // close clears view subscriptions; reopen views to subscribe again.
    for (const leaf of this.app.workspace.getLeavesOfType(MOBILE_VIEW))
      leaf.detach();
    void this.openChat();
  }
  async openChat() {
    const file = this.app.workspace.getActiveFile();
    if (file?.extension === "md") this.lastNote = file;
    let leaf = this.app.workspace.getLeavesOfType(MOBILE_VIEW)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: MOBILE_VIEW, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    this.syncMobileChrome();
  }
  localKey(key: string) {
    return (
      "pi-agent-phone:" +
      (this.client.credential?.hostId ?? "unpaired") +
      ":" +
      key
    );
  }
  openSettings() {
    (this.app as any).setting.open();
    (this.app as any).setting.openTabById(this.manifest.id);
  }
}

export class PairPhoneModal extends PhoneSheet {
  constructor(
    private plugin: MobilePlugin,
    private initial = "",
  ) {
    super(plugin.app, "连接电脑或云端");
  }
  onOpen() {
    this.contentEl.createEl("p", {
      text: "连接云端时，在电脑 Obot 命令面板运行「手机配对云端」。连接电脑时，在设置的「连接 → 手机连接」生成配对码。扫码或将配对码粘贴到下方。",
    });
    let code = this.initial,
      name = "我的手机";
    const advanced = this.contentEl.createEl("details", {
      cls: "pi-phone-setting-details",
    });
    advanced.createEl("summary", { text: "手机名称" });
    new Setting(advanced).setName("设备名称").addText((text) =>
      text.setValue(name).onChange((value) => {
        name = value;
      }),
    );
    new Setting(this.contentEl).setName("一次性配对码").addTextArea((text) =>
      text
        .setValue(code)
        .setPlaceholder("pi-agent:…")
        .onChange((value) => {
          code = value;
        }),
    );
    this.contentEl.appendChild(advanced);
    this.contentEl.createEl("p", {
      cls: "pi-muted",
      text: "仅配对自己信任的服务。同类连接会被新配对替换，另一类连接保留。",
    });
    const status = this.contentEl.createDiv({
      attr: { role: "status", "aria-live": "polite" },
    });
    new Setting(this.contentEl).addButton((button) =>
      button
        .setButtonText("配对并连接")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          status.setText("正在配对…");
          try {
            await this.plugin.pair(code, name);
            new Notice("已连接助手");
            this.close();
          } catch (error) {
            status.setText(
              String(error) + "。若配对已被接收，请重新生成配对码。",
            );
          } finally {
            button.setDisabled(false);
          }
        }),
    );
  }
}
export class PhoneSettings extends PluginSettingTab {
  private unsubscribe?: () => void;
  constructor(
    app: any,
    private plugin: MobilePlugin,
  ) {
    super(app, plugin);
  }
  display() {
    this.unsubscribe?.();
    this.unsubscribe = renderPhoneSettings(this.containerEl, this.plugin, () => {
      (this.app as any).setting.close();
      void this.plugin.openChat();
    });
  }
  hide() {
    this.unsubscribe?.();
  }
}

export function renderPhoneSettings(
  el: HTMLElement,
  plugin: MobilePlugin,
  openAssistants: () => void,
) {
  el.empty();
  el.addClass("pi-settings", "pi-phone-settings");
  el.createEl("h2", { text: "连接助手" });
  const targets = el.createDiv({ cls: "pi-phone-setting-actions" });
  const buttons = (["desktop","cloud"] as const).map(target => {
    const button = targets.createEl("button");
    button.onclick = async () => {
      try { await plugin.selectTarget(target); }
      catch (error) { new Notice(String(error)); }
      finally { update(); }
    };
    return {target, button};
  });
  const card = el.createDiv({ cls: "pi-phone-computer-card" });
  const head = card.createDiv({ cls: "pi-phone-computer-head" });
  setIcon(head.createSpan({ cls: "pi-phone-computer-icon", attr: { "aria-hidden": "true" } }), "monitor");
  const identity = head.createDiv();
  const title = identity.createEl("h3", {
    text: plugin.client.credential?.vaultName ?? "连接电脑或云端",
  });
  const status = identity.createEl("p", {
    cls: "pi-phone-computer-status",
    attr: { role: "status", "aria-live": "polite" },
  });
  const update = () => {
    for (const {target, button} of buttons) {
      const active = Boolean(plugin.client.credential) && plugin.target === target;
      button.setText((target === "cloud" ? "云端" : "电脑") + (active ? " · 当前" : ""));
      button.toggleClass("mod-cta", active);
      button.setAttribute("aria-pressed", String(active));
      button.disabled = active;
    }
    if (status.textContent !== plugin.client.status) status.setText(plugin.client.status);
    card.toggleClass("is-connected", plugin.client.connected);
    card.toggleClass("is-offline", Boolean(plugin.client.credential) && !plugin.client.connected);
    remove.disabled = !plugin.client.credential;
    const address = plugin.client.credential?.endpoint ?? "尚未配对";
    if (endpoint.textContent !== address) endpoint.setText(address);
    const name = plugin.client.description?.vaultName ?? plugin.client.credential?.vaultName ?? "连接电脑或云端";
    if (title.textContent !== name) title.setText(name);
    const action = plugin.client.connected ? "打开助手" : plugin.client.credential ? "重新连接" : "输入配对码";
    if (connect.textContent !== action) connect.setText(action);
  };
  const actions = card.createDiv({ cls: "pi-phone-setting-actions" });
  const connect = actions.createEl("button", {
    text: plugin.client.credential ? "重新连接" : "输入配对码",
    cls: "mod-cta",
  });
  connect.addEventListener("click", async () => {
    if (plugin.client.connected) {
      openAssistants();
      return;
    }
    if (!plugin.client.credential) {
      new PairPhoneModal(plugin).open();
      return;
    }
    connect.disabled = true;
    try {
      await plugin.client.connect(plugin.client.credential);
      update();
    } catch (error) {
      new Notice(String(error));
    } finally {
      connect.disabled = false;
    }
  });
  el.createEl("p", {
    cls: "pi-phone-settings-lead",
    text: "电脑连接需要保持 Obsidian 打开。云端可独立文字聊天，支持调用云端已授权的工具。",
  });
  const group = el.createDiv({ cls: "pi-phone-setting-group" });
  const help = group.createEl("details", { cls: "pi-phone-setting-details" });
  help.createEl("summary", { text: "连接不上？" });
  help.createEl("p", {
    text: "云端连接请检查网络与服务状态。电脑连接请确认电脑未休眠、Obsidian 已打开。远程连接请检查两端网络；局域网连接请确认设备处于同一网络。",
  });
  const details = group.createEl("details", { cls: "pi-phone-setting-details" });
  details.createEl("summary", { text: "连接详情与移除" });
  const endpoint = details.createEl("p", { cls: "pi-phone-endpoint" });
  const detailActions = details.createDiv({ cls: "pi-phone-setting-actions" });
  detailActions.createEl("button", { text: "输入新配对码" })
    .addEventListener("click", () => new PairPhoneModal(plugin).open());
  const remove = detailActions.createEl("button", { text: "移除连接", cls: "mod-warning" });
  remove.addEventListener("click", () => {
    const modal = new PhoneSheet(plugin.app, "移除当前连接？");
    modal.contentEl.createEl("p", {
      text: "只移除当前配对，保留另一份连接和原有聊天。撤销设备权限需在对应服务上操作。",
    });
    modal.action("x", "取消", () => {});
    modal.action("unlink", "移除连接", () => {
      plugin.forget();
      update();
    });
    modal.open();
  });
  const about = group.createEl("details", { cls: "pi-phone-setting-details" });
  about.createEl("summary", { text: "助手与数据说明" });
  about.createEl("p", {
    text: "模型和权限由当前连接的服务管理。两份连接分别保存，切换不会把草稿转发到另一端。锁屏后暂停接收，已提交任务继续执行，回到前台后刷新。",
  });
  new Setting(about)
    .setName("启动时打开 Obot")
    .setDesc("打开 Obsidian 时自动进入手机助手。")
    .addToggle((toggle) => toggle.setValue(plugin.autoOpen()).onChange((value) => {
      try { plugin.setAutoOpen(value); }
      catch (error) { toggle.setValue(!value); new Notice("设置未保存：" + String(error)); }
    }));
  update();
  return plugin.client.subscribe((event) => {
    if (event.type === "connection") update();
  });
}
