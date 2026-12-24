import { acceptChatStage, type ChatStageCommit } from "../shared/chat-stage.ts";
import { agentFolders, formatAgentScope } from "../shared/agent-scopes.ts";
import { safeRemoteMarkdown } from "./artifacts.ts";
import { receiptOwner, receiptPositions } from "./collaboration-timeline.ts";
import { delegationAnchor, isDelegationMessage } from "../shared/delegation.ts";
import {
  addIcon,
  ItemView,
  Notice,
  MarkdownRenderer,
  Component,
  setIcon,
  type WorkspaceLeaf,
} from "obsidian";
import type MobilePlugin from "./main.ts";
import { renderPhoneSettings } from "./main.ts";
import { PhoneArtifactView, phoneArtifactCard, updatePhoneArtifactCard } from "./phone-artifact.ts";
import { ARTIFACT_KIND_META } from "../shared/artifacts.ts";
import type { MobileArtifactActivity } from "../shared/mobile-artifacts.ts";
import { PhoneSheet } from "./sheet.ts";
import {
  iconButton,
  renderWorkingChecklist,
  toolLabel,
} from "../plugin/ui-elements.ts";
import { PhoneAvatars } from "./avatar-sync.ts";
import { remoteId } from "../shared/mobile-wire.ts";
import { latestByAgent, recentChats, toolSteps } from "../shared/conversation-ui.ts";
import { MarkdownCache } from "../plugin/markdown-cache.ts";
import { StreamingMarkdownRenderer } from "../plugin/chat/stream-markdown.ts";
import { readContacts, saveContacts } from "./contact-cache.ts";
import { ConversationCache, sameConversationData } from "./conversation-cache.ts";
import { DelegationFlow } from "../plugin/delegation-flow.ts";
import { readPhoneFile } from "./local-file.ts";
import { installContactEdgeFeedback } from "./contact-edge-feedback.ts";
import { installContactMotion } from "./contact-motion.ts";
import { SlashMenu } from "../plugin/slash-menu.ts";
import { handleSlashUI } from "../plugin/command-ui.ts";
import { CommandDraft } from "../plugin/command-draft.ts";
import { parseSlash } from "../shared/slash-commands.ts";
import { renderInteractionCard } from "../plugin/interaction-card.ts";
import type {
  ChatInteractionReply,
  ChatInteractionRequest,
} from "../shared/chat-interaction.ts";
import { errorText } from "../shared/types.ts";
import { renderAssistantModel } from "./assistant-model.ts";
import { PhoneToday } from "./today-view.ts";
import type { AgentPermissions } from "../shared/permissions.ts";
import type {
  AgentRecord,
  Conversation,
  ConversationSummary,
  DelegationRecord,
  RunProgress,
  ToolEvent,
} from "../shared/types.ts";
import {
  describePreview,
  linkChatFiles,
  presentMessage,
  type ExpenseArtifact,
} from "./artifacts.ts";

export const MOBILE_VIEW = "pi-agent-mobile-chat";
const ATTACHMENT_TYPES = [
  ".md", ".canvas", ".base", ".txt", ".json", ".csv", ".tsv", ".yaml", ".yml",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".png", ".jpg", ".jpeg", ".webp", ".gif",
  "image/png", "image/jpeg", "image/webp", "image/gif",
].join(",");
const sourceName = (source: string) =>
  ({ mobile: "手机", desktop: "电脑", weixin: "微信", delegation: "助手任务" })[
    source
  ] ?? source;
const safeMarkdown = safeRemoteMarkdown;

function activityIndex(conversation: Conversation & { messageOffset?: number }) {
  return (conversation.messageOffset ?? 0) + conversation.messages.findLastIndex(
    (message) => message.role === "user" || message.kind === "progress",
  );
}
interface Outbox {
  supportsArtifacts?: true;
  command?: boolean;
  operationId: string;
  id: string;
  text: string;
  attachment?: { path: string; text: string; local?: boolean };
  image?: { name: string; data: string };
}

interface PendingSend {
  operation: Outbox;
  after: number;
  finished?: boolean;
  failed?: boolean;
}

const FIRST_PAGE = 16;

export class MobileChatView extends ItemView {
  private agent?: AgentRecord;
  private conversation?: Conversation;
  private unsubscribe?: () => void;
  private header!: HTMLElement;
  private statusEl!: HTMLElement;
  private statusTitle!: HTMLElement;
  private statusText!: HTMLElement;
  private retryButton!: HTMLButtonElement;
  private scrollButton!: HTMLButtonElement;
  private settings?: HTMLElement;
  private disposeSettings?: () => void;
  private timeline!: HTMLElement;
  private footer!: HTMLElement;
  private interactionEl!: HTMLElement;
  private interactions: ChatInteractionRequest[] = [];
  private interactionRevision = 0;
  private responseStatus!: HTMLElement;
  private responseAvatar!: HTMLElement;
  private responseText!: HTMLElement;
  private responseAgentId?: string;
  private input!: HTMLTextAreaElement;
  private sendButton!: HTMLButtonElement;
  private slashMenu?: SlashMenu;
  private commandPending = false;
  private attachmentEl!: HTMLElement;
  private attachment?: { path: string; text: string; local?: boolean };
  private imageAttachment?: { name: string; data: string };
  private imageDrafts = new Map<string, { name: string; data: string }>();
  private homeFileInput!: HTMLInputElement;
  private fileSelectionVersion = 0;
  private generation = 0;
  private refreshVersion = 0;
  private closed = false;
  private sending = false;
  private limit = FIRST_PAGE;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private draftTimer?: ReturnType<typeof setTimeout>;
  private messagesDirty = false;
  private pendingSendRow?: HTMLElement;
  private checklistEl?: HTMLUListElement;
  private streamFrame?: number;
  private lastStreamPaint = 0;
  private searchFrame?: number;
  private dockResize?: ResizeObserver;
  private timelineResize?: ResizeObserver;
  private lastChecklist?: RunProgress["checklist"];
  private nativeSizing = false;
  private dirtyStreams = new Set<string>();
  private streams = new Map<string, { text: string; seq: number; finished?: boolean; started?: boolean }>();
  private streamNodes = new Map<
    string,
    { row: HTMLElement; renderer: StreamingMarkdownRenderer; component?: Component; shown: string }
  >();
  private pendingSends = new Map<string, PendingSend>();
  private delegationViews = new Map<string, DelegationFlow>();
  private incoming: DelegationRecord[] = [];
  private incomingAgentId?: string;
  private incomingRevision = 0;
  private describing?: Promise<void>;
  private error = "";
  private home!: HTMLElement;
  private homeList!: HTMLElement;
  private homeContacts!: HTMLElement;
  private contactFeedback?: ReturnType<typeof installContactEdgeFeedback>;
  private contactMotion?: ReturnType<typeof installContactMotion>;
  private pendingHomeRender = false;
  private pendingRecentPrefetch = false;
  private homeRows!: HTMLElement;
  private homeEntries = new Map<string, { key: string; button: HTMLButtonElement }>();
  private cachedContacts: AgentRecord[] = [];
  private homeAgents = new Map<string, AgentRecord>();
  private homePinned: AgentRecord[] = [];
  private homePins?: { key: string; grid: HTMLElement };
  private directoryMode = false;
  private visibleChats = 40;
  private chatListCache?: {source: ConversationSummary[]; ordered: ConversationSummary[]};
  private orderedChats() {
    if (this.chatListCache?.source !== this.summaries)
      this.chatListCache = {source: this.summaries, ordered: recentChats(this.summaries)};
    return this.chatListCache!.ordered;
  }
  private loadingHome = false;
  private refreshPending = false;
  private homeFailure = "";
  private homeEmpty?: HTMLElement;
  private homeSearch!: HTMLInputElement;
  private settingsTrigger?: HTMLElement;
  private homeDock!: HTMLElement;
  private homeInput!: HTMLTextAreaElement;
  private homeSend!: HTMLButtonElement;
  private homeSlash?: SlashMenu;
  private submittingFromHome = false;
  private homeMode = true;
  private summaries: ConversationSummary[] = [];
  private summariesLoaded = false;
  private prefetchRevision = 0;
  private conversationCache = new ConversationCache((id) =>
    this.plugin.client.call<Conversation>("conversation.get", { id, limit: FIRST_PAGE }),
  );
  private homeRevision = 0;
  private homeRefreshTimer?: ReturnType<typeof setTimeout>;
  private markdownCache: MarkdownCache;
  private avatars: PhoneAvatars;
  private today?: PhoneToday;
  private artifacts?: PhoneArtifactView;
  private artifactActivity = new Map<string, Map<string, MobileArtifactActivity>>();
  private liveArtifactCards?: HTMLElement;
  private previousRunning?: boolean;
  private shownAttachment?: string;
  constructor(
    leaf: WorkspaceLeaf,
    readonly plugin: MobilePlugin,
  ) {
    super(leaf);
    this.markdownCache = this.addChild(new MarkdownCache(this.app));
    this.avatars = new PhoneAvatars(this.app, (agentId, version) =>
      this.plugin.client.call("agent.avatar", { agentId, version }),
    );
  }
  getViewType() {
    return MOBILE_VIEW;
  }
  getDisplayText() {
    return this.agent?.name ?? "Pi Agent";
  }
  getIcon() {
    return "messages-square";
  }
  async onOpen() {
    addIcon(
      "pi-phone-obsidian",
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 2.5 6.8 6.4 4.5 14.3 10.5 21.5l7.2-2.4 1.8-8.1zM13.5 2.5 11 11l-6.5 3.3M11 11l6.7 8.1M11 11l8.5 0"/></svg>',
    );
    this.closed = false;
    this.loadingHome = this.refreshPending = false;
    this.previousRunning = undefined;
    this.shownAttachment = undefined;
    const el = this.contentEl;
    el.empty();
    this.nativeSizing = el.ownerDocument.defaultView?.CSS.supports("field-sizing", "content") ?? false;
    el.addClass("pi-agent-view", "pi-phone-view");
    this.today = new PhoneToday(el, this.app, this.plugin.client, (id) => {
      this.today?.close(false);
      void this.openConversation(id);
    }, (path, agentId) => void this.readNote(path, agentId));
    this.header = el.createDiv({ cls: "pi-chat-header pi-phone-header" });
    this.statusEl = el.createDiv({
      cls: "pi-phone-connection",
      attr: { role: "status", "aria-live": "polite" },
    });
    setIcon(this.statusEl.createSpan({ cls: "pi-phone-connection-icon", attr: { "aria-hidden": "true" } }), "circle-alert");
    const statusCopy = this.statusEl.createDiv({ cls: "pi-phone-connection-copy" });
    this.statusTitle = statusCopy.createEl("strong");
    this.statusText = statusCopy.createSpan();
    this.retryButton = this.statusEl.createEl("button", { text: "重试" });
    this.retryButton.addEventListener("click", () => void this.reconnect());
    this.home = el.createDiv({ cls: "pi-phone-home" });
    const search = this.home.createDiv({
      cls: "pi-phone-home-search",
      attr: { hidden: "" },
    });
    this.homeSearch = search.createEl("input", {
      type: "search",
      attr: { placeholder: "搜索聊天标题或摘要", "aria-label": "搜索" },
    });
    const cancel = search.createEl("button", { text: "取消", attr: {type:"button"} });
    cancel.onclick = () => this.closeSearch();
    this.homeSearch.addEventListener("keydown", e => {
      if (e.key === "Escape") this.closeSearch();
    });
    this.homeSearch.addEventListener("input", () => {
      this.visibleChats = 40;
      if (this.searchFrame !== undefined) return;
      this.searchFrame = el.ownerDocument.defaultView!.requestAnimationFrame(() => {
        this.searchFrame = undefined;
        if (!this.closed && this.homeMode) this.renderHome();
      });
    });
    this.homeList = this.home.createDiv({ cls: "pi-phone-home-list" });
    this.homeContacts = this.homeList.createDiv({ cls: "pi-phone-home-contacts" });
    this.homeHero = this.homeContacts.createEl("button", {cls: "pi-home-hero"});
    this.homeHero.hidden = true;
    this.homeHero.onclick = () => {
      const agent = this.composerAgent();
      if (agent) void this.selectAgent(agent);
    };
    this.homeRows = this.homeContacts.createDiv({
      cls: "pi-phone-recent",
      attr: { "aria-label": "通讯录" },
    });
    this.contactFeedback = installContactEdgeFeedback(this.homeList, this.homeContacts);
    this.contactMotion = installContactMotion(this.homeList, () => {
      if (!this.homeMode || this.settings) return;
      if (this.pendingHomeRender) this.renderHome();
      if (this.pendingRecentPrefetch) this.prefetchRecent(this.summaries);
    });
    this.homeDock = this.home.createDiv({ cls: "pi-phone-home-dock" });
    iconButton(
      this.homeDock,
      "pi-phone-obsidian",
      "返回 Obsidian 笔记",
      () => void this.plugin.leaveChat(),
      "pi-phone-round pi-phone-return",
    );
    const homeComposer = this.homeDock.createDiv({
      cls: "pi-chat-composer",
    });
    const homeLine = homeComposer.createDiv({ cls: "pi-composer-line" });
    this.homeInput = homeLine.createEl("textarea", {
      attr: {
        rows: "1",
        placeholder: "给助手发送消息",
        "aria-label": "给常用助手发送消息",
      },
    });
    this.homeInput.addEventListener("input", () => {
      this.resizeHomeInput();
      this.updateHomeSend(Boolean(this.plugin.client.description?.agents?.length));
    });
    this.homeSend = iconButton(
      homeLine,
      "arrow-up",
      "发送给常用助手",
      () => void this.sendFromHome(),
      "pi-send-button",
    );
    if (this.homeSlash) this.removeChild(this.homeSlash);
    this.homeSlash = this.addChild(new SlashMenu(homeComposer, this.homeInput, (text) => {
      this.homeInput.value = text;
      void this.sendFromHome();
    }));
    this.timeline = el.createDiv({
      cls: "pi-chat-messages pi-phone-messages",
      attr: { "aria-label": "助手聊天" },
    });
    this.timeline.addEventListener(
      "click",
      (event) => this.openChatNoteLink(event),
      true,
    );
    this.responseStatus = el.createDiv({ cls: "pi-phone-response-status", attr: { role: "status", "aria-live": "polite" } });
    this.responseAvatar = this.responseStatus.createDiv({ cls: "pi-phone-response-avatar", attr: { "aria-hidden": "true" } });
    this.responseText = this.responseStatus.createSpan({ cls: "pi-phone-response-text" });
    this.responseStatus.hidden = true;
    this.footer = el.createDiv({ cls: "pi-composer-dock" });
    this.scrollButton = iconButton(
      this.footer, "arrow-down", "回到最新消息",
      () => { this.timeline.scrollTop = this.timeline.scrollHeight; },
      "pi-phone-round pi-phone-latest",
    );
    this.scrollButton.hidden = true;
    this.timeline.addEventListener("scroll", () => this.updateScrollButton(), { passive: true });
    // Keep the last message visible across keyboard and multiline composer changes.
    const Observer = el.ownerDocument.defaultView?.ResizeObserver;
    if (Observer) {
      this.dockResize = new Observer(() => {
        const height = this.homeDock.offsetHeight;
        if (height) this.home.style.setProperty("--pi-dock-height", height + "px");
      });
      this.dockResize.observe(this.homeDock);
      let lastHeight = 0;
      this.timelineResize = new Observer(() => {
        const height = this.timeline.clientHeight;
        if (!this.homeMode && height && lastHeight && height !== lastHeight) {
          if (this.timeline.scrollHeight - this.timeline.scrollTop - lastHeight <= 100)
            this.timeline.scrollTop = this.timeline.scrollHeight;
          this.updateScrollButton();
        }
        lastHeight = height;
      });
      this.timelineResize.observe(this.timeline);
    }
    this.interactionEl = this.footer.createDiv({ cls: "pi-interaction-dock" });
    this.interactionEl.hidden = true;
    const composer = this.footer.createDiv({ cls: "pi-chat-composer" });
    this.attachmentEl = composer.createDiv({ cls: "pi-attachment-list" });
    const line = composer.createDiv({ cls: "pi-composer-line" });
    this.homeFileInput = this.createAttachmentInput(el);
    this.homeFileInput.hidden = true;
    const attachment = line.createDiv({ cls: "pi-phone-add-file" });
    setIcon(attachment.createSpan({ attr: { "aria-hidden": "true" } }), "plus");

    const picker = this.createAttachmentInput(attachment);
    if (this.plugin.target === "cloud") {
      picker.setAttribute("aria-label", "引用同步库文件名");
      picker.addEventListener("click", () => new Notice("云端只引用文件名，不上传手机文件"));
    }
    // WebKit can anchor its native menu to this rendered input. Preserve the
    // editor's focus on press and let the input's normal click open the picker.
    const preserveEditor = (event: MouseEvent) => {
      if (event.button === 0 && el.ownerDocument.activeElement === this.input)
        event.preventDefault();
    };
    picker.addEventListener("pointerdown", preserveEditor);
    picker.addEventListener("mousedown", preserveEditor);
    this.input = line.createEl("textarea", {
      attr: {
        rows: "1",
        placeholder: "发消息给助手…",
        "aria-label": "聊天消息",
      },
    });
    const persistDraft = () => {
      try { this.saveDraft(); } catch (error) { this.fail(error); }
    };
    this.input.addEventListener("input", () => {
      clearTimeout(this.draftTimer);
      this.draftTimer = setTimeout(persistDraft, 180);
      this.resizeInput();
      this.updateSendButton();
    });
    this.registerDomEvent(el.ownerDocument, "visibilitychange", () => {
      if (el.ownerDocument.hidden && this.draftTimer) persistDraft();
    });
    if (this.slashMenu) this.removeChild(this.slashMenu);
    this.slashMenu = this.addChild(
      new SlashMenu(composer, this.input, (text) => {
        this.input.value = text;
        void this.runSlash(text);
      }),
    );
    // Mobile Return inserts a newline; sending uses the explicit touch button.
    this.sendButton = iconButton(
      line,
      "arrow-up",
      "发送给电脑",
      () => void this.sendOrStop(),
      "pi-send-button",
    );
    this.unsubscribe = this.plugin.client.subscribe((event) =>
      this.onEvent(event),
    );
    await this.showHome();
  }
  async onClose() {
    this.dockResize?.disconnect();
    this.timelineResize?.disconnect();
    if (this.searchFrame !== undefined) this.contentEl.ownerDocument.defaultView?.cancelAnimationFrame(this.searchFrame);
    this.searchFrame = undefined;
    this.contactFeedback?.dispose();
    this.contactMotion?.dispose();
    this.pendingHomeRender = this.pendingRecentPrefetch = false;
    this.homeEntries.clear();
    this.homeAgents.clear();
    this.cachedContacts = [];
    this.homePins = this.homeEmpty = undefined;
    this.avatars.clearChat();
    this.closed = true;
    this.artifacts?.dispose();
    this.artifacts = undefined;
    this.today?.dispose();
    this.today = undefined;
    this.slashMenu?.close();
    this.homeSlash?.close();
    this.closeSettings();
    this.markdownCache.clear();
    this.clearStreamNodes();
    this.generation++;
    this.homeRevision++;
    this.prefetchRevision++;
    this.conversationCache.clear();
    this.clearCollaboration();
    this.saveDraft();
    this.unsubscribe?.();
    clearTimeout(this.refreshTimer);
    this.cancelStreamFrame();
    clearTimeout(this.homeRefreshTimer);
    this.refreshTimer = this.homeRefreshTimer = undefined;
  }
  private welcome() {
    this.today?.close(false);
    this.setScreen(true);
    this.contactFeedback?.reset();
    this.homeList.empty();
    this.contactMotion?.sync();
    this.timeline.empty();
    this.homeSearch.value = "";
    this.homeSearch.parentElement!.hidden = true;
    const welcome = this.homeList.createDiv({ cls: "pi-phone-welcome" });
    const manager = {
      avatar: "builtin:coordinator",
      name: "总管",
    } as AgentRecord;
    this.avatars.render(welcome, manager);
    welcome.createEl("h2", { text: "你的助手，随时聊" });
    welcome.createEl("p", {
      cls: "pi-muted",
      text: "连接电脑或云端，在手机上和助手聊天。",
    });
    const actions = welcome.createDiv({ cls: "pi-phone-welcome-actions" });
    actions
      .createEl("button", { text: "连接电脑或云端", cls: "mod-cta" })
      .addEventListener("click", () => this.openSettings());
    if (!this.plugin.client.credential) {
      actions.createEl("button", { text: "返回 Obsidian" })
        .addEventListener("click", () => void this.plugin.leaveChat());
    }
  }
  private async reconnect() {
    const { client } = this.plugin;
    this.error = "";
    this.controls();
    if (client.connected && this.homeFailure) return this.refreshHome();
    if (!client.connected && client.credential) {
      this.retryButton.disabled = true;
      try {
        await client.connect(client.credential);
      } catch (error) {
        this.fail(error);
      } finally {
        this.retryButton.disabled = false;
      }
    }
  }
  private fail(error: unknown) {
    if (this.closed) return;
    this.error = error instanceof Error ? error.message : String(error);
    this.controls();
    new Notice(this.error);
  }
  private renderHeader() {
    if (this.closed) return;
    this.avatars.clearChat();
    this.header.empty();
    this.header.hidden = this.homeMode && !this.plugin.client.credential && !this.plugin.client.description;
    if (this.header.hidden) return;
    if (this.homeMode) {
      const account = iconButton(
        this.header,
        "user-round",
        "设置与连接",
        () => this.homeMenu(),
        "pi-phone-round pi-phone-account pi-phone-host",
      );
      const icon = account.firstElementChild;
      if (icon) account.createSpan({ cls: "pi-phone-account-disc" }).append(icon);
      iconButton(
        this.header,
        "plus",
        "新聊天与聊天历史",
        () => {
          const sheet = new PhoneSheet(this.app, "聊天");
          sheet.action("plus", "新聊天", () => this.startChat());
          sheet.action("history", "聊天历史", () => new PhoneHistory(this).open());
          sheet.open();
        },
        "pi-phone-round",
      );
      return;
    }
    iconButton(
      this.header,
      "chevron-left",
      this.directoryMode ? "返回助手列表" : "返回最近聊天",
      () => void this.showHome(),
      "pi-phone-round",
    );
    const identity = this.header.createEl("button", {
      cls: "pi-phone-identity",
      attr: { "aria-label": (this.agent?.name ?? "助手") + "，资料与聊天操作" },
    });
    const copy = identity.createSpan({ cls: "pi-phone-identity-copy" });
    copy.createEl("strong", { text: this.agent?.name ?? "Obot" });
    const status = copy.createSpan({ cls: "pi-phone-identity-status" });
    status.createSpan({ cls: "pi-phone-live-dot", attr: { "aria-hidden": "true" } });
    status.createSpan({ text: "正在处理…" });
    setIcon(identity.createSpan({ cls: "pi-phone-identity-chevron" }), "chevron-down");
    identity.addEventListener("click", () => this.chatMenu());
    iconButton(
      this.header,
      this.plugin.target === "cloud" ? "cloud" : "monitor",
      "连接与状态",
      () => this.connectionInfo(),
      "pi-phone-round pi-phone-host",
    );
    this.updateChatAvatar();
  }
  private updateChatAvatar(toolName?: string) {
    if (this.settings) return;
    const identity = this.header?.querySelector<HTMLElement>(".pi-phone-identity");
    if (!identity || !this.agent) return;
    const connected = this.plugin.client.connected;
    const conversation = connected ? this.conversation : undefined;
    const streamed = conversation && this.streams.get(conversation.id)?.text;
    this.avatars.updateChat(
      identity,
      this.agent,
      conversation,
      toolName ? { phase: "tool", toolName }
        : streamed ? { phase: "responding" } : conversation?.progress,
      Boolean(conversation && this.activeInteractions(conversation.id).length > 0),
    );
  }
  private updateHomeSend(hasAgent: boolean) {
    const disabled = !this.plugin.client.connected || this.sending || this.submittingFromHome ||
      !hasAgent || !this.homeInput.value.trim();
    if (disabled !== this.homeSend.disabled) this.homeSend.disabled = disabled;
  }
  private updateSendButton() {
    const client = this.plugin.client;
    const running = this.conversation?.status === "running";
    const draft = this.input.value.trim();
    const guiding =
      running &&
      Boolean(draft) &&
      !this.attachment &&
      !this.imageAttachment &&
      !parseSlash(draft);
    const showStop = running && !guiding;
    if (showStop !== this.previousRunning) {
      setIcon(this.sendButton, showStop ? "square" : "arrow-up");
      this.previousRunning = showStop;
    }
    const target = this.plugin?.target === "cloud" ? "云端" : "电脑";
    const label = showStop ? "停止" + target + "任务" : guiding ? "补充到当前任务" : "发送给" + target;
    if (this.sendButton.getAttribute("aria-label") !== label) this.sendButton.setAttribute("aria-label", label);
    const disabled =
      !client.connected ||
      this.sending ||
      !this.conversation ||
      (!running && this.pendingSends.has(this.conversation.id) && !this.outbox()) ||
      Boolean(this.conversation.archive) ||
      Boolean(this.conversation.background || this.conversation.execution) ||
      (!running && !draft && !this.attachment && !this.imageAttachment && !this.outbox());
    if (this.sendButton.disabled !== disabled) this.sendButton.disabled = disabled;
  }
  private controls() {
    if (!this.statusEl) return;
    const client = this.plugin.client;
    const offline = !client.connected && Boolean(client.credential);
    const title = offline ? "连接已断开" : "操作未完成";
    if (this.statusTitle.textContent !== title) this.statusTitle.setText(title);
    const status = this.error || client.status;
    if (this.statusText.textContent !== status) this.statusText.setText(status);
    this.statusText.hidden = status === this.statusTitle.textContent;
    this.statusEl.hidden =
      !this.error &&
      (client.connected || client.isConnecting || (this.homeMode && !client.credential));
    this.retryButton.hidden = (client.connected && !this.homeFailure) || !client.credential;
    const host = this.header.querySelector(".pi-phone-host");
    host?.classList.toggle("is-connected", client.connected);
    host?.classList.toggle("is-connecting", client.isConnecting);
    host?.setAttribute("title", client.status);
    const identityStatus = this.header.querySelector<HTMLElement>(".pi-phone-identity-status");
    if (identityStatus) identityStatus.hidden = this.conversation?.status !== "running";
    this.updateResponseStatus();
    this.updateSendButton();
    this.input.disabled =
      this.sending ||
      Boolean(this.conversation?.background || this.conversation?.execution);
    const placeholder = this.conversation?.archive
      ? "已归档，点助手名开始新聊天"
      : "问问" + (this.agent?.name ?? "助手") + "…";
    if (this.input.placeholder !== placeholder) this.input.placeholder = placeholder;
    if (this.homeDock)
      this.homeDock.hidden = (!client.credential && !client.description) || !this.homeMode;
    if (this.homeInput && this.homeSend && this.homeMode) {
      const agent = this.composerAgent();
      const homePlaceholder = agent
        ? "问问" + agent.name + "…"
        : client.isConnecting ? "问问助手…" : "连接后即可发送";
      if (this.homeInput.placeholder !== homePlaceholder)
        this.homeInput.placeholder = homePlaceholder;
      this.homeInput.disabled = this.submittingFromHome;
      this.updateHomeSend(Boolean(agent && client.description));
      this.homeSend.setAttribute(
        "aria-label",
        agent ? "发送给" + agent.name : "发送",
      );
    }
    const attachmentName = this.imageAttachment?.name ?? this.attachment?.path ?? "";
    if (this.shownAttachment === attachmentName) return;
    this.shownAttachment = attachmentName;
    this.attachmentEl.empty();
    if (attachmentName) {
      const button = this.attachmentEl.createEl("button", {
        text: "本地文件 · " + attachmentName + " ×",
        cls: "pi-text-button",
      });
      button.addEventListener("click", () => {
        this.attachment = undefined;
        this.imageAttachment = undefined;
        this.saveDraft();
        this.controls();
      });
    }
  }
  private draftKey(id = this.conversation?.id) {
    return this.plugin.localKey("draft:" + id);
  }
  private saveDraft() {
    clearTimeout(this.draftTimer);
    this.draftTimer = undefined;
    if (this.conversation && this.input) {
      if (this.imageAttachment) this.imageDrafts.set(this.conversation.id, this.imageAttachment);
      else this.imageDrafts.delete(this.conversation.id);
      this.app.saveLocalStorage(this.draftKey(), {
        text: this.input.value,
        attachment: this.attachment,
      });
    }
  }
  private outbox(): Outbox | undefined {
    return this.conversation
      ? (this.app.loadLocalStorage(
          this.plugin.localKey("outbox:" + this.conversation.id),
        ) ?? undefined)
      : undefined;
  }
  private createAttachmentInput(parent: HTMLElement) {
    const input = parent.createEl("input", {
      type: "file",
      attr: { accept: ATTACHMENT_TYPES, "aria-label": "添加附件" },
    });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (!file) return;
      if (this.plugin.target === "cloud") {
        if (!this.conversation || this.homeMode || this.input.disabled) return;
        const name = file.name.replace(/[\r\n]/g, " ");
        this.input.setRangeText("「" + name + "」", this.input.selectionStart, this.input.selectionEnd, "end");
        this.input.dispatchEvent(new this.input.ownerDocument.defaultView!.Event("input"));
        this.input.focus();

      } else void this.attachLocalFile(file);
    });
    return input;
  }
  private async attachLocalFile(file: File) {
    const selection = ++this.fileSelectionVersion;
    const generation = this.generation;
    const wasHome = this.homeMode;
    const homeText = wasHome ? this.homeInput.value : "";
    try {
      const value = await readPhoneFile(file);
      if (value.kind === "text" && value.text.endsWith("[附件内容过长，已截断；不能将片段当作完整文件。]"))
        new Notice("文件较长，本次只发送前 80000 个字符。");
      if (this.closed || selection !== this.fileSelectionVersion || generation !== this.generation || this.homeMode !== wasHome) return;
      if (value.kind === "image" && !this.plugin.client.description?.mobileImageUpload)
        throw Error("请先更新电脑端 Obot，才能发送手机图片");
      if (wasHome) {
        const agent = this.composerAgent();
        if (!agent || !this.plugin.client.connected) throw Error("请先连接电脑并选择助手");
        await this.selectAgent(agent);
        if (selection !== this.fileSelectionVersion || !this.conversation || this.homeMode || this.agent?.id !== agent.id) return;
        if (homeText && this.homeInput.value === homeText) {
          this.input.value = [this.input.value, homeText].filter(Boolean).join("\n");
          this.homeInput.value = "";
          this.resizeHomeInput();
          this.resizeInput();
        }
      }
      if (!this.conversation) throw Error("请先打开聊天");
      this.attachment = value.kind === "text" ? { path: value.name, text: value.text, local: true } : undefined;
      this.imageAttachment = value.kind === "image" ? { name: value.name, data: value.data } : undefined;
      this.saveDraft();
      this.controls();
    } catch (error) {
      if (selection === this.fileSelectionVersion) this.fail("无法添加文件：" + errorText(error));
    }
  }
  private async selectAgent(agent: AgentRecord, fresh = false, conversationId?: string) {
    if (!this.plugin.client.connected || !this.plugin.client.description) {
      new Notice(this.plugin.client.isConnecting ? "正在连接…" : "尚未连接，请重试");
      return;
    }
    if (conversationId && this.conversationCache?.has(conversationId)) {
      return this.openConversation(conversationId);
    }
    this.saveDraft();
    this.agent = agent;
    this.conversation = undefined;
    this.interactions = [];
    this.renderInteractions();
    this.input.value = "";
    this.attachment = undefined;
    this.imageAttachment = undefined;
    this.error = "";
    this.limit = FIRST_PAGE;
    const generation = ++this.generation;
    this.selectHomeAgent(agent.id);
    this.setScreen(false);
    this.resizeInput();
    this.timeline.setText("正在读取对话…");
    try {
      if (conversationId) {
        await this.openConversation(conversationId);
        return;
      }
      if (fresh) {
        await this.newConversation();
        return;
      }
      const list = this.summariesLoaded
        ? this.summaries.filter((item) => item.agentId === agent.id && !item.archive)
        : await this.plugin.client.call<ConversationSummary[]>(
            "conversation.list", { agentId: agent.id },
          );
      if (generation !== this.generation || this.closed) return;
      const selected = this.app.loadLocalStorage(
        this.plugin.localKey("selected:" + agent.id),
      );
      const item = list.find((c) => c.id === selected) ?? list[0];
      if (item) await this.openConversation(item.id);
      else {
        await this.newConversation();
      }
    } catch (e) {
      if (generation === this.generation) this.fail(e);
    }
  }
  async openConversation(id: string) {
    this.slashMenu?.close();
    this.homeSlash?.close();
    this.saveDraft();
    this.imageAttachment = undefined;
    const generation = ++this.generation;
    try {
      const cached = this.conversationCache.get(id);
      const conversation = cached ?? await this.conversationCache.load(id);
      if (this.closed || generation !== this.generation) return;
      const previousId = this.conversation?.id;
      const headerAgent = this.agent?.id;
      this.conversation = conversation;
      if(previousId !== id || this.incomingAgentId !== conversation.agentId){this.clearCollaboration();this.incomingAgentId=conversation.agentId;}
      this.imageAttachment = this.imageDrafts.get(id);
      this.agent = this.plugin.client.description.agents.find(
        (a: AgentRecord) => a.id === conversation.agentId,
      );
      this.selectHomeAgent(conversation.agentId);
      this.app.saveLocalStorage(
        this.plugin.localKey("selected:" + conversation.agentId),
        id,
      );
      const draft = this.app.loadLocalStorage(this.draftKey(id));
      this.input.value = draft?.text ?? "";
      this.attachment = draft?.attachment;
      this.error = "";
      this.limit = FIRST_PAGE;
      if (this.homeMode || previousId || !this.agent || headerAgent !== this.agent.id) this.setScreen(false);
      else {
        // Cold selection already mounted the same header while awaiting the page.
        this.updateChatAvatar();
        this.controls();
      }
      this.resizeInput();
      this.renderMessages(previousId === id ? "refresh" : "open");
      this.interactions = [];
      this.renderInteractions();
      void this.refreshInteractions(id);
      void this.refreshIncoming(conversation.agentId,generation);
      if (cached) void this.refreshConversation();
    } catch (e) {
      if (generation === this.generation) this.fail(e);
    }
  }
  private async newConversation() {
    if (!this.agent || this.sending) return;
    const generation = this.generation,
      agentId = this.agent.id;
    const carry = this.conversation?.archive
      ? { text: this.input.value, attachment: this.attachment }
      : undefined;
    try {
      const item = await this.plugin.client.mutation<Conversation>(
        "conversation.create",
        { agentId: this.agent.id },
      );
      if (
        this.closed ||
        this.homeMode ||
        generation !== this.generation ||
        this.agent?.id !== agentId
      )
        return;
      await this.openConversation(item.id);
      if (carry && this.conversation?.id === item.id && !this.homeMode) {
        this.input.value = carry.text;
        this.attachment = carry.attachment;
        this.saveDraft();
        this.controls();
      }
    } catch (e) {
      if (generation === this.generation) this.fail(e);
    }
  }
  private async refreshConversation() {
    const revision = ++this.refreshVersion;
    const id = this.conversation?.id,
      generation = this.generation;
    if (!id || this.closed) return;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    const limit = this.limit;
    const stream = this.streams.get(id);
    const pending = this.pendingSends.get(id);
    const pendingFinished = pending?.finished;
    try {
      const value = await this.plugin.client.call<Conversation>(
        "conversation.get",
        { id, limit },
      );
      if (
        revision !== this.refreshVersion ||
        this.closed ||
        generation !== this.generation ||
        this.conversation?.id !== id ||
        limit !== this.limit
      )
        return;
      const changed = !sameConversationData(this.conversation, value);
      if (changed) this.conversation = value;
      if (limit === FIRST_PAGE) this.conversationCache.put(value);
      let redraw = changed || this.messagesDirty;
      if (stream?.finished && this.streams.get(id) === stream && value.status !== "running") {
        this.streams.delete(id);
        redraw = true;
      }
      if (pending && pendingFinished && this.pendingSends.get(id) === pending) {
        this.pendingSends.delete(id);
        redraw ||= Boolean(this.pendingSendRow?.isConnected);
        if (pending.failed && !this.confirmedPendingSend(value, pending) && !this.input.value.trim()) {
          this.input.value = pending.operation.text;
          this.attachment = pending.operation.attachment;
          this.imageAttachment = pending.operation.image;
          this.resizeInput();
          this.saveDraft();
        }
      }
      if (redraw) this.renderMessages();
      this.controls();
      void this.refreshInteractions(id);
    } catch (e) {
      if (revision === this.refreshVersion && generation === this.generation) this.fail(e);
    }
  }
  private activeInteractions(id = this.conversation?.id) {
    return id
      ? this.interactions.filter(
          (req) => req.conversationId === id || req.rootConversationId === id,
        )
      : [];
  }
  private renderInteractions() {
    if (!this.interactionEl) return;
    this.interactionEl.empty();
    const items = this.activeInteractions();
    this.interactionEl.hidden = !items.length;
    for (const req of items) {
      renderInteractionCard(this.interactionEl, req, (reply) => {
        void this.resolveInteraction(req.id, reply);
      });
    }
    this.updateScrollButton();
  }
  private async refreshInteractions(expectedId = this.conversation?.id) {
    if (this.plugin.target === "cloud" || !expectedId || this.closed || !this.plugin.client.connected) return;
    const revision = ++this.interactionRevision;
    try {
      const items = await this.plugin.client.call<ChatInteractionRequest[]>(
        "chat.interactions",
        { conversationId: expectedId },
      );
      if (
        revision !== this.interactionRevision ||
        this.closed ||
        this.conversation?.id !== expectedId
      )
        return;
      this.interactions = Array.isArray(items) ? items : [];
      this.renderInteractions();
      this.updateResponseStatus();
    } catch {
      /* Ignore transient poll errors or older desktop hosts without chat.interactions. */
    }
  }
  private async resolveInteraction(id: string, reply: ChatInteractionReply) {
    try {
      await this.plugin.client.call("chat.interaction.resolve", { id, reply });
      this.interactions = this.interactions.filter((item) => item.id !== id);
      this.renderInteractions();
      this.updateResponseStatus();
      await this.refreshInteractions();
    } catch (e) {
      this.fail(e);
      await this.refreshInteractions();
    }
  }
  private queueRefresh() {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refreshConversation();
    }, 90);
  }
  private async loadOlder() {
    const c = this.conversation,
      generation = this.generation;
    if (!c) return;
    try {
      const older = await this.plugin.client.call<
        Conversation & { messageOffset: number }
      >("conversation.get", {
        id: c.id,
        limit: 60,
        before: (c as any).messageOffset ?? 0,
      });
      if (
        generation !== this.generation ||
        this.conversation !== c ||
        this.closed
      )
        return;
      const end = (c as any).messageOffset ?? 0;
      // A page contains its own events. Keep already loaded turns and replace
      // the older range, including legacy unscoped events only at the beginning.
      c.events = [
        ...older.events.filter((event) =>
          event.messageIndex === undefined
            ? older.messageOffset === 0
            : event.messageIndex >= older.messageOffset &&
              event.messageIndex < end,
        ),
        ...c.events.filter((event) =>
          event.messageIndex === undefined
            ? older.messageOffset !== 0
            : event.messageIndex >= end,
        ),
      ];
      c.messages.unshift(...older.messages);
      (c as any).messageOffset = older.messageOffset;
      c.delegations = [...(older.delegations ?? []), ...(c.delegations ?? [])];
      this.limit = c.messages.length;
      this.renderMessages("prepend");
    } catch (e) {
      this.fail(e);
    }
  }
  refreshAvatars() {
    const agents = this.plugin.client.description?.agents;
    if (this.closed || !agents) return;
    if (this.homeMode && this.contactMotion?.scrolling) {
      this.pendingHomeRender = true;
      return;
    }
    if (this.agent) {
      const current = agents.find((agent: AgentRecord) => agent.id === this.agent?.id);
      if (current) this.agent = current;
    }
    this.avatars.refresh(this.contentEl, agents);
    if (this.homeMode) this.contactMotion?.sync();
    this.updateResponseStatus();
  }
  private onEvent(event: any) {
    if (this.closed) return;
    if (event.type === "tool.event" && this.today?.isOpen) this.today.refresh();
    if (event.type === "artifact.activity") {
      this.rememberArtifactActivity(event);
      if (event.conversationId === this.conversation?.id && !this.homeMode && !this.settings) {
        const follow = this.timeline.scrollHeight - this.timeline.scrollTop - this.timeline.clientHeight < 100;
        this.renderArtifactActivity(event.conversationId);
        if (follow) this.timeline.scrollTop = this.timeline.scrollHeight;
        this.updateScrollButton();
      }
      return;
    }
    if (event.type === "artifact.changed" && event.conversationId === this.conversation?.id && !this.homeMode) {
      this.artifacts?.invalidate(event.artifactId, event.version, event.at);
      if (!event.contentOnly && this.conversation?.artifactCards?.some((card) => card.id === event.artifactId)) {
        this.conversationCache.invalidate(event.conversationId);
        this.queueRefresh();
      }
      return;
    }
    if (event.type === "connection") {
      const client = this.plugin.client;
      this.controls();
      if (!client.connected) {
        if (this.homeMode && !client.description && client.credential) this.renderHomeWhenStill();
        if (this.today?.isOpen) this.today.refresh();
        return;
      }
      if (client.description) {
        // connect() already validated host.describe. Do not open the page again.
        if (this.homeMode) {
          this.renderHomeWhenStill();
          void this.refreshHome();
        } else {
          this.refreshAvatars();
          if (this.today?.isOpen) this.today.refresh();
          if (this.conversation?.id) void this.refreshInteractions(this.conversation.id);
        }
      } else if (!this.describing) {
        // Polling can recover after the initial handshake failed.
        this.describing = this.plugin.refreshDescription()
          .then(async () => {
            if (this.closed || !this.homeMode) return;
            this.renderHomeWhenStill();
            await this.refreshHome();
          })
          .catch((e) => this.fail(e))
          .finally(() => { this.describing = undefined; });
      }
    } else if (event.type === "remote.reset") {
      this.conversationCache.clear();
      this.summariesLoaded = false;
      this.homeRevision++;
      this.loadingHome = this.refreshPending = false;
      this.prefetchRevision++;
      this.artifactActivity.clear();
      for (const activity of event.artifacts ?? []) this.rememberArtifactActivity(activity);
      this.streams.clear();
      for (const stream of event.streams ?? [])
        this.streams.set(stream.conversationId, stream);
      const id = this.conversation?.id;
      if (id && !this.homeMode) {
        if (!this.settings) {
          if (this.streams.get(id)?.text) this.ensureStreamNode(id);
          this.renderArtifactActivity(id);
        }
        this.dirtyStreams.add(id);
        this.flushStreams();
        void this.refreshInteractions(id);
      }
      const pending = id && this.pendingSends.get(id);
      if (pending && !pending.finished)
        void this.plugin.client.call("operation.get", { id: pending.operation.operationId })
          .then((operation) => this.onEvent({ type: "remote.operation", operation }))
          .catch(() => {});
      this.queueRefresh();
      if (!this.describing)
        this.describing = this.plugin
          .refreshDescription()
          .then(() => {
            if (this.agent)
              this.agent = this.plugin.client.description.agents.find(
                (a: AgentRecord) => a.id === this.agent!.id,
              );
            if (this.closed) return;
            if (this.homeMode) {
              this.renderHomeWhenStill();
              void this.refreshHome();
            } else this.renderHeader();
          })
          .catch((e) => this.fail(e))
          .finally(() => {
            this.describing = undefined;
          });
    } else if (event.type === "chat.streamReset") {
      const id = event.conversationId;
      const before = this.streams.get(id);
      if (before && event.remoteSequence <= before.seq) return;
      this.streams.set(id, { text: "", seq: event.remoteSequence });
      if (!this.homeMode && id === this.conversation?.id) {
        const handled = event.stage && this.commitStreamStage(event.stage);
        if (!handled) {
          this.dirtyStreams.add(id);
          this.flushStreams();
          this.queueRefresh();
        }
        if (handled && !this.settings && this.artifactActivity.has(id)) this.renderArtifactActivity(id);
        this.updateResponseStatus();
      } else if (!this.homeMode) this.delegationViews.get(id)?.stream("");
    } else if (event.type === "chat.delta") {
      const before = this.streams.get(event.conversationId);
      if (before && event.remoteSequence <= before.seq) return;
      const previousText = before?.finished ? "" : before?.text ?? "";
      const started = !before?.finished && (before?.started ?? /\S/.test(previousText));
      const firstContent = !started && /\S/.test(event.delta);
      this.streams.set(event.conversationId, {
        text: previousText + event.delta,
        started: started || firstContent,
        seq: event.remoteSequence,
      });
      if (!this.homeMode &&
          (event.conversationId === this.conversation?.id || this.delegationViews.has(event.conversationId))) {
        this.dirtyStreams.add(event.conversationId);
        if (!this.settings && event.conversationId === this.conversation?.id &&
            firstContent) {
          this.ensureStreamNode(event.conversationId);
          this.flushStreams();
          if (this.artifactActivity.has(event.conversationId)) this.renderArtifactActivity(event.conversationId);
          this.updateResponseStatus();
        } else this.scheduleStream();
      }
    } else if (event.type === "chat.progress") {
      if (!this.homeMode && this.conversation && event.conversationId === this.conversation.id) {
        this.conversation.progress = event.progress;
        this.updateResponseStatus();
        this.updateProgress(event.progress);
      }
    } else if (event.type === "conversation.changed") {
      if(event.agentId===this.agent?.id && event.source==="delegation") void this.refreshIncoming(event.agentId,this.generation);
      this.conversationCache.invalidate(event.id);
      if (event.status !== "running") this.artifactActivity.delete(event.id);
      // Keep the current stream visible until its final conversation is fetched.
      const stream = this.streams.get(event.id);
      if (stream && event.status !== "running") {
        if (event.id !== this.conversation?.id) this.streams.delete(event.id);
        else if (!stream.finished) this.streams.set(event.id, { ...stream, finished: true });
      }
      if (!this.homeMode && event.id === this.conversation?.id) {
        if (event.status !== "running") {
          this.updateProgress(undefined);
          this.queueRefresh();
        } else {
          const c = this.conversation!;
          if (c.status !== event.status || event.messageCount !== (c.totalMessages ?? (c.messageOffset ?? 0) + c.messages.length))
            this.queueRefresh();
        }
      }
      if (this.homeMode) this.queueHomeRefresh();
    } else if (event.type === "delegation.updated") {
      if (
        this.conversation &&
        event.parentConversationId === this.conversation.id
      ) {
        const records = (this.conversation.delegations ??= []);
        const index = records.findIndex(
          (r) => r.conversationId === event.conversationId,
        );
        if (index >= 0) records[index] = event;
        else records.push(event);
        this.messagesDirty = true;
        this.queueRefresh();
      }
    } else if (
      event.type === "chat.interaction" &&
      !this.homeMode &&
      this.conversation?.id &&
      event.conversationId === this.conversation.id
    ) {
      void this.refreshInteractions(this.conversation.id);
    } else if (
      event.type === "tool.event" &&
      event.conversationId === this.conversation?.id
    ) {
      const conversation = this.conversation!;
      conversation.events.push(event);
      if (this.settings) { this.messagesDirty = true; return; }
      this.updateResponseStatus();
      if (conversation.status !== "running") {
        this.messagesDirty = true;
        this.queueRefresh();
      }
    } else if (
      event.type === "remote.operation"
    ) {
      const pending = this.pendingSends.get(event.operation.conversationId);
      if (pending && pending.operation.operationId === event.operation.id &&
          event.operation.status !== "accepted") {
        pending.finished = true;
        pending.failed = event.operation.status === "failed";
      }
      if (event.operation.conversationId !== this.conversation?.id) return;
      if (
        event.operation.status === "failed" ||
        event.operation.status === "uncertain"
      )
        this.fail(event.operation.error);
      this.queueRefresh();
    } else if (event.type === "agents" || event.type === "model.status") {
      void this.plugin
        .refreshDescription()
        .then(() => {
          if (this.closed) return;
          this.refreshAvatars();
          if (this.homeMode) this.renderHomeWhenStill();
        })
        .catch((e) => this.fail(e));
    }
  }
  private renderMessages(mode: "refresh" | "prepend" | "open" = "refresh") {
    const c = this.conversation;
    if (!c) return;
    if (this.settings) { this.messagesDirty = true; return; }
    this.messagesDirty = false;
    this.markdownCache.reset(c.id);
    const retained = new Set<string>();
    const previousTop = this.timeline.scrollTop;
    const previousHeight = this.timeline.scrollHeight;
    const follow = mode === "open" || (mode === "refresh" &&
      previousHeight - previousTop - this.timeline.clientHeight < 100);
    const wanted=new Set([...(c.delegations??[]).map(r=>r.conversationId),...this.incoming.map(r=>r.conversationId)]);
    for(const [id,view] of this.delegationViews)if(!wanted.has(id)){view.dispose();this.delegationViews.delete(id);}
    const offset = (c as any).messageOffset ?? 0;
    const start = Math.max(0, c.messages.length - this.limit);
    const eventGroups = new Map<number | undefined, ToolEvent[]>();
    const delegated = new Set(
      c.delegations?.map((record) => record.messageIndex),
    );
    for (const event of c.events) {
      if (
        delegated.has(event.messageIndex!) &&
        (event.name === "delegate_task" || event.name.startsWith("delegate:"))
      )
        continue;
      const index =
        Number.isSafeInteger(event.messageIndex) && event.messageIndex! >= 0
          ? event.messageIndex
          : undefined;
      const group = eventGroups.get(index);
      if (group) group.push(event);
      else eventGroups.set(index, [event]);
    }
    const carried = this.streamNodes.get(c.id);
    const liveText = this.streams.get(c.id)?.text;
    const preserve = carried && liveText?.startsWith(carried.shown) && (c.status === "running" || liveText);
    if (preserve) this.streamNodes.delete(c.id);
    this.clearStreamNodes();
    this.timeline.empty();
    this.pendingSendRow = undefined;
    if (c.parent)
      this.timeline
        .createEl("button", { cls: "pi-text-button", text: "← 返回总管对话" })
        .addEventListener(
          "click",
          () => void this.openConversation(c.parent!.conversationId),
        );
    if (c.archive) {
      const banner = this.timeline.createDiv({ cls: "pi-source-banner" });
      banner.createSpan({ text: "已归档到电脑 · " + c.archive.path });
      banner
        .createEl("button", { text: "阅读归档", cls: "pi-text-button" })
        .addEventListener("click", () => void this.readNote(c.archive!.path));
    }
    const pending = this.outbox();
    if (pending && !this.sending) {
      const warning = this.timeline.createDiv({ cls: "pi-source-banner pi-phone-outbox-warning" });
      warning.createSpan({
        text: "上一条发送结果待确认；重试使用同一个任务编号，避免重复执行。",
      });
      warning
        .createEl("button", { text: "检查接收状态", cls: "pi-text-button" })
        .addEventListener("click", () => void this.checkOutbox());
    }
    if ((c as any).messageOffset > 0 || c.messages.length > this.limit)
      this.timeline
        .createEl("button", { text: "加载更早消息", cls: "pi-text-button" })
        .addEventListener("click", () => void this.loadOlder());
    if (!c.messages.length && !this.incoming.length && !c.parent && !c.archive && c.status !== "running" && this.agent) {
      const empty = this.timeline.createDiv({ cls: "pi-phone-chat-empty" });
      this.avatars.render(empty, this.agent);
      empty.createEl("h3", { text: "和" + this.agent.name + "聊聊" });
      if (this.agent.description) empty.createEl("p", { text: this.agent.description });
    }
    const incoming = !c.background && !c.execution ? receiptPositions(c.messages, this.incoming) : [];
    const delegationsByIndex = new Map<number, DelegationRecord[]>();
    for (const record of c.delegations ?? []) {
      const index = delegationAnchor({ ...record, messageIndex: record.messageIndex - offset }, c.messages);
      const records = delegationsByIndex.get(index);
      if (records) records.push(record);
      else delegationsByIndex.set(index, [record]);
    }
    for (let index = start; index < c.messages.length; index++) {
      for (const item of incoming) if (item.index === index || (index === start && item.index < start)) this.delegation(item.record, retained, true);
      const message = c.messages[index];
      if (isDelegationMessage(message, c, offset + index)) continue;
      const previous = c.messages[index - 1];
      if (
        !previous ||
        new Date(message.at).getTime() - new Date(previous.at).getTime() >
          15 * 60_000
      ) {
        this.timeline.createDiv({
          cls: "pi-phone-date",
          text: this.messageStamp(new Date(message.at)),
        });
      }
      const row = this.timeline.createDiv({
        cls:
          "pi-message pi-message-" +
          message.role +
          (message.kind === "command" ? " pi-message-command" : ""),
      });
      row.dataset.messageIndex = String(offset + index);
      if (message.role === "user" && (message.origin ?? c.source) !== "mobile")
        row.createDiv({
          cls: "pi-message-origin",
          text: sourceName(message.origin ?? c.source),
        });
      // User text is a literal instruction; assistant Markdown links open the
      // remote read-only note viewer rather than a same-named local note.
      const events = eventGroups.get(offset + index);
      if (message.role === "user")
        row.createDiv({
          cls: "pi-message-bubble markdown-rendered",
          text: message.text,
        });
      else {
        this.renderRichText(
          row,
          String(index + ((c as any).messageOffset ?? 0)),
          message.text,
          events ?? [],
          retained,
          message.at,
        );
        if (this.plugin.client.description?.artifactWorkspace && message.artifactRefs?.length) {
          const cards = row.createDiv({ cls: "pi-phone-artifact-cards" });
          for (const ref of message.artifactRefs) {
            const item = c.artifactCards?.find((entry) => entry.id === ref.artifactId);
            const live = this.liveArtifactCards?.dataset.conversationId === c.id
              ? Array.from(this.liveArtifactCards.querySelectorAll("button")).find((button) =>
                  button.dataset.artifactId === ref.artifactId && button.dataset.version === String(ref.version))
              : undefined;
            const card = phoneArtifactCard(cards, item, ref.version, () => this.openArtifacts(ref), live);
            if (live) {
              delete card.dataset.toolCallId;
              cards.appendChild(card);
            }
          }
        }
        if (message.text.trim()) {
          const copy = iconButton(row, "copy", "复制回复", async () => {
            try {
              await navigator.clipboard.writeText(message.text);
              new Notice("已复制回复");
            } catch (error) {
              new Notice("无法复制回复：" + errorText(error));
            }
          }, "pi-phone-copy");
          copy.createSpan({ text: "复制", attr: { "aria-hidden": "true" } });
        }
      }
      if (message.role === "user" && message.localAttachmentName)
        row.createDiv({ cls: "pi-muted", text: "本地文件 · " + message.localAttachmentName });
      if (message.role === "user" && message.imageCount)
        row.createDiv({ cls: "pi-muted", text: "图片 · " + message.imageCount + " 张" });
      for (const record of delegationsByIndex.get(index) ?? []) this.delegation(record, retained);
    }
    for (const item of incoming) if (item.index === c.messages.length) this.delegation(item.record, retained, true);
    this.renderPendingSend();
    if (c.status === "running" || this.streams.get(c.id)?.text) {
      if (preserve && carried) {
        this.timeline.appendChild(carried.row);
        this.streamNodes.set(c.id, carried);
      }
      const entry = this.ensureStreamNode(c.id);
      if (liveText) {
        this.dirtyStreams.add(c.id);
        if (!entry.shown.trim()) this.flushStreams();
        else this.scheduleStream();
      }
    }
    this.renderArtifactActivity(c.id);
    this.timeline.createDiv({
      cls: "pi-phone-result-status",
      text: {
        idle: "",
        running: "",
        failed: "本次任务未完成，请查看错误消息",
        cancelled: "任务已停止，已完成的修改保留",
      }[c.status],
    });
    this.checklistEl = this.timeline.createEl("ul", {
      cls: "pi-working-checklist",
      attr: { hidden: "" },
    });
    this.lastChecklist = c.status === "running" ? c.progress?.checklist : undefined;
    renderWorkingChecklist(this.checklistEl, this.lastChecklist);
    this.markdownCache.retain(retained);
    if (follow) this.timeline.scrollTop = this.timeline.scrollHeight;
    else if (mode === "prepend")
      this.timeline.scrollTop = Math.max(0, previousTop + this.timeline.scrollHeight - previousHeight);
    else this.timeline.scrollTop = previousTop;
    this.updateScrollButton();
  }
  private updateProgress(progress?: RunProgress) {
    if (!this.checklistEl?.isConnected || this.homeMode || this.settings) return;
    const checklist = this.conversation?.status === "running" ? progress?.checklist : undefined;
    if (sameConversationData(this.lastChecklist, checklist)) return;
    this.lastChecklist = checklist;
    const follow =
      this.timeline.scrollHeight - this.timeline.scrollTop - this.timeline.clientHeight < 100;
    renderWorkingChecklist(this.checklistEl, checklist);
    if (follow) this.timeline.scrollTop = this.timeline.scrollHeight;
  }
  private updateScrollButton() {
    const hidden = this.homeMode ||
      this.timeline.scrollHeight - this.timeline.scrollTop - this.timeline.clientHeight <= 100;
    if (hidden !== this.scrollButton.hidden) this.scrollButton.hidden = hidden;
  }
  private clearCollaboration() {
    for(const view of this.delegationViews.values())view.dispose();
    this.delegationViews.clear();this.incoming=[];this.incomingAgentId=undefined;this.incomingRevision++;
  }
  private async refreshIncoming(agentId:string,generation:number) {
    if (this.plugin.target === "cloud") return;
    const revision = ++this.incomingRevision;
    const conversation = this.conversation;
    if (!conversation || conversation.background || conversation.execution) return;
    try {
      const list=await this.plugin.client.call<ConversationSummary[]>("conversation.list",{agentId,includeBackground:true});
      if(this.closed||generation!==this.generation||revision!==this.incomingRevision||this.agent?.id!==agentId)return;
      const startKey = this.plugin.localKey("collaboration-start:" + conversation.id);
      const storedStart = this.app.loadLocalStorage(startKey);
      const startedAt = storedStart || conversation.messages[0]?.at || conversation.updatedAt;
      if (!storedStart) this.app.saveLocalStorage(startKey, startedAt);
      const incoming: DelegationRecord[] = list.filter(c=>c.source==="delegation"&&c.parent&&c.parent.agentId!==agentId&&!c.archive)
        .filter(c => {
          const key = this.plugin.localKey("collaboration-owner:" + c.id);
          const owner = this.app.loadLocalStorage(key);
          const chosen = receiptOwner(owner?.conversationId, conversation.id, startedAt, owner?.at ?? c.updatedAt);
          if (!owner && chosen) this.app.saveLocalStorage(key, { conversationId: chosen, at: c.updatedAt });
          return chosen === conversation.id;
        })
        .slice(0,30).reverse().map(c=>({conversationId:c.id,parentConversationId:c.parent!.conversationId,messageIndex:c.parent!.messageIndex,
          fromAgentId:c.parent!.agentId,toAgentId:agentId,task:"",summary:c.title,messageCount:c.messageCount,
          status:c.status==="running"?"running":c.status==="failed"?"failed":c.status==="cancelled"?"cancelled":c.messageCount===0?"queued":"completed",updatedAt:this.app.loadLocalStorage(this.plugin.localKey("collaboration-owner:" + c.id))?.at ?? c.updatedAt}));
      if (!sameConversationData(this.incoming, incoming)) {
        this.incoming = incoming;
        this.renderMessages();
      }
    } catch { /* Older desktop versions may not expose background records. */ }
  }
  private delegation(record: DelegationRecord, _retained: Set<string>, receiver=false) {
    let view=this.delegationViews.get(record.conversationId);
    if(!view){
      view=new DelegationFlow(this.timeline,this,{
        app:this.app,viewerAgentId:receiver?this.agent?.id:undefined,
        agents:()=>this.plugin.client.description.agents as AgentRecord[],
        avatar:(el,agent)=>{this.avatars.render(el, agent);},
        load:(id,before)=>this.plugin.client.call("conversation.get",{id,limit:60,...(before===undefined?{}:{before})}),
        subscribe:(listener)=>this.plugin.client.subscribe(listener),
        render:(text,el,owner)=>MarkdownRenderer.render(this.app,safeMarkdown(text),el,"",owner).catch(()=>el.setText(text)),
      },record);
      this.delegationViews.set(record.conversationId,view);
      if(receiver){const date=new Date(record.updatedAt);if(!Number.isNaN(date.getTime()))view.el.prepend(view.el.createDiv({cls:"pi-phone-date",text:this.messageStamp(date)}));}
    } else {this.timeline.appendChild(view.el);view.update(record);}
    const text=this.streams.get(record.conversationId)?.text;if(text)view.stream(text);
  }
  private renderRichText(
    parent: HTMLElement,
    key: string,
    text: string,
    events: ToolEvent[],
    retained: Set<string>,
    at?: string,
  ) {
    const segments = presentMessage(
      text,
      events.map((event) => ({
        name: event.name,
        status: event.status,
        detail: event.detail,
      })),
    );
    if (segments.length === 1 && segments[0].type === "text") {
      retained.add(key);
      void this.markdownCache.render(
        key,
        safeMarkdown(segments[0].text),
        "",
        parent,
        "pi-message-bubble markdown-rendered",
      ).ready;
      return;
    }
    let part = 0;
    for (const segment of segments) {
      if (segment.type === "text") {
        const partKey = key + ":" + part++;
        retained.add(partKey);
        void this.markdownCache.render(
          partKey,
          safeMarkdown(segment.text),
          "",
          parent,
          "pi-message-bubble markdown-rendered",
        ).ready;
      } else this.renderArtifact(parent, segment.artifact, at);
    }
  }
  private renderArtifact(parent: HTMLElement, artifact: ExpenseArtifact, at?: string) {
    const card = parent.createDiv({
      cls: "pi-artifact pi-artifact-expense",
    });
    const head = card.createDiv({ cls: "pi-artifact-hd" });
    head.createSpan({ cls: "pi-artifact-kicker", text: "记账" });
    head.createSpan({ cls: "pi-artifact-badge", text: artifact.badge });
    const body = card.createDiv({ cls: "pi-artifact-bd" });
    body.createDiv({ cls: "pi-artifact-title", text: artifact.category });
    const when = this.expenseWhen(artifact, at);
    if (when) body.createDiv({ cls: "pi-artifact-sub", text: when });
    this.renderExpenseMini(body, artifact);
    if (artifact.path && artifact.action)
      this.artifactAction(card, artifact.action, artifact.path);
  }
  private artifactAction(card: HTMLElement, label: string, path: string) {
    card
      .createEl("button", {
        cls: "pi-artifact-action",
        text: label,
        attr: { type: "button" },
      })
      .addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        void this.readNote(path);
      });
  }
  private renderExpenseMini(parent: HTMLElement, expense: ExpenseArtifact) {
    const box = parent.createDiv({ cls: "pi-mini-ledger" });
    const row = box.createDiv({ cls: "pi-ledger-row" });
    row.createSpan({ text: expense.item || "金额" });
    row.createSpan({ cls: "pi-ledger-amt", text: expense.amount });
    if (expense.total && expense.totalLabel) {
      const total = box.createDiv({ cls: "pi-ledger-row is-total" });
      total.createSpan({ text: expense.totalLabel });
      total.createSpan({ cls: "pi-ledger-amt", text: expense.total });
    }
  }
  private expenseWhen(expense: ExpenseArtifact, at?: string) {
    const date = at ? new Date(at) : undefined;
    const day = date && !Number.isNaN(date.getTime()) ? this.dayLabel(date) : "";
    if (expense.time) return (day ? day + " " : "") + expense.time;
    if (!date || Number.isNaN(date.getTime())) return "";
    return (
      day +
      " " +
      date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    ).trim();
  }
  private messageStamp(date: Date) {
    const day = this.dayLabel(date);
    if (day === "昨天") return day;
    return (
      day +
      " " +
      date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    );
  }
  private updateResponseStatus() {
    if (!this.responseStatus || this.settings) return;
    const c = this.conversation;
    const visible = !this.homeMode && c?.status === "running" && !!this.agent;
    this.responseStatus.hidden = !visible;
    if (!visible || !c || !this.agent) {
      this.updateChatAvatar();
      return;
    }
    if (this.responseAgentId !== this.agent.id) {
      this.responseAvatar.empty();
      this.avatars.render(this.responseAvatar, this.agent);
      this.responseAgentId = this.agent.id;
    }
    const waiting = this.activeInteractions(c.id).length > 0;
    const index = activityIndex(c);
    const live = toolSteps(c.events).reverse().find(event => event.status === "running" &&
      (event.messageIndex === undefined || event.messageIndex === index));
    this.updateChatAvatar(live?.name);
    const label = waiting
      ? "等待你确认…"
      : live ? "正在" + toolLabel(live.name) + "…" : this.streams.get(c.id)?.text ? "正在回复…" : "正在处理…";
    if (this.responseText.textContent !== label) this.responseText.setText(label);
  }
  private clearStreamNodes() {
    for (const entry of this.streamNodes.values()) {
      entry.renderer.dispose();
      if (entry.component) {
        this.removeChild(entry.component);
        entry.component = undefined;
      }
    }
    this.streamNodes.clear();
  }
  private commitStreamStage(stage: ChatStageCommit) {
    const c = this.conversation;
    if (!c) return false;
    const result = acceptChatStage(c, stage);
    if (result === "invalid") return false;
    if (result === "known") {
      const old = this.streamNodes.get(c.id);
      old?.renderer.dispose();
      old?.row.remove();
      this.streamNodes.delete(c.id);
      return true;
    }
    this.refreshVersion++;
    this.conversationCache.invalidate(c.id);
    if (result === "gap") this.queueRefresh();
    if (this.settings) { this.messagesDirty = true; return true; }
    const follow = this.timeline.scrollHeight - this.timeline.scrollTop - this.timeline.clientHeight < 100;
    const entry = this.ensureStreamNode(c.id);
    entry.row.dataset.messageIndex = String(stage.index);
    entry.row.hidden = false;
    if (entry.shown !== stage.message.text) entry.renderer.update(stage.message.text);
    entry.renderer.dispose();
    this.streamNodes.delete(c.id);
    this.dirtyStreams.delete(c.id);
    if (follow) this.timeline.scrollTop = this.timeline.scrollHeight;
    this.updateScrollButton();
    return true;
  }
  private cancelStreamFrame() {
    if (this.streamFrame !== undefined)
      this.timeline?.ownerDocument.defaultView?.cancelAnimationFrame(this.streamFrame);
    this.streamFrame = undefined;
    this.dirtyStreams.clear();
  }
  private scheduleStream() {
    if (this.streamFrame !== undefined || this.closed || this.homeMode || this.settings) return;
    const win = this.timeline?.ownerDocument.defaultView;
    if (!win) return;
    this.streamFrame = win.requestAnimationFrame((now) => {
      this.streamFrame = undefined;
      // Markdown parsing reads the whole response. Merge deltas on long replies.
      const length = this.streams.get(this.conversation?.id ?? "")?.text.length ?? 0;
      const interval = length > 32000 ? 80 : length > 8000 ? 48 : length > 2000 ? 32 : 16;
      if (now - this.lastStreamPaint < interval && this.dirtyStreams.size) {
        this.scheduleStream();
        return;
      }
      this.lastStreamPaint = now;
      this.flushStreams();
    });
  }
  private flushStreams() {
    if (this.homeMode || this.settings || !this.dirtyStreams.size) return;
    const follow = this.timeline.scrollHeight - this.timeline.scrollTop - this.timeline.clientHeight < 100;
    let changed = false;
    for (const id of this.dirtyStreams) {
      const text = this.streams.get(id)?.text ?? "";
      const entry = this.streamNodes.get(id);
      if (entry?.renderer.isConnected && text !== entry.shown) {
        entry.shown = text;
        entry.row.hidden = !text;
        entry.renderer.update(text);
        changed = true;
      }
      this.delegationViews.get(id)?.stream(text);
    }
    this.dirtyStreams.clear();
    if (changed && follow) this.timeline.scrollTop = this.timeline.scrollHeight;
    else if (changed) this.updateScrollButton();
  }
  private ensureStreamNode(id: string, text = "") {
    const existing = this.streamNodes.get(id);
    if (existing?.renderer.isConnected) {
      if (text && text !== existing.shown) {
        existing.shown = text;
        existing.row.hidden = false;
        existing.renderer.update(text);
      }
      return existing;
    }
    if (existing) {
      existing.renderer.dispose();
      if (existing.component) {
        this.removeChild(existing.component);
        existing.component = undefined;
      }
    }
    const row = this.timeline.createDiv({ cls: "pi-message pi-message-assistant" });
    row.hidden = !text;
    const liveCards = this.liveArtifactCards?.parentElement === this.timeline ? this.liveArtifactCards : undefined;
    (liveCards ?? this.timeline.querySelector(".pi-phone-result-status"))?.before(row);
    const bubble = row.createDiv({
      cls: "pi-message-bubble markdown-rendered pi-phone-stream",
    });
    const entry: {
      row: HTMLElement;
      renderer: StreamingMarkdownRenderer;
      component?: Component;
      shown: string;
    } = {
      row,
      renderer: undefined as unknown as StreamingMarkdownRenderer,
      shown: text,
    };
    const disposeComponent = () => {
      if (!entry.component) return;
      this.removeChild(entry.component);
      entry.component = undefined;
    };
    entry.renderer = new StreamingMarkdownRenderer(bubble, {
      transform: text => safeMarkdown(linkChatFiles(text)),
      enhanceBlock: async (md, target) => {
        if (!entry.component) {
          entry.component = this.addChild(new Component());
        }
        await MarkdownRenderer.render(this.app, md, target, "", entry.component);
      },
      onReset: disposeComponent,
    });
    if (text) entry.renderer.update(text);
    this.streamNodes.set(id, entry);
    return entry;
  }
  private rememberArtifactActivity(event: MobileArtifactActivity) {
    let calls = this.artifactActivity.get(event.conversationId);
    if (event.done) {
      calls?.delete(event.toolCallId);
      if (!calls?.size) this.artifactActivity.delete(event.conversationId);
      return;
    }
    if (!calls) this.artifactActivity.set(event.conversationId, calls = new Map());
    calls.set(event.toolCallId, event);
  }

  private renderArtifactActivity(id: string) {
    if (this.liveArtifactCards?.dataset.conversationId !== id) {
      this.liveArtifactCards?.remove();
      this.liveArtifactCards = undefined;
    }
    const calls = this.artifactActivity.get(id);
    if (!calls?.size) {
      this.liveArtifactCards?.remove();
      this.liveArtifactCards = undefined;
      return;
    }
    const refs = new Set(this.conversation?.messages.flatMap((message) =>
      (message.artifactRefs ?? []).map((ref) => JSON.stringify([ref.artifactId, ref.version]))) ?? []);
    const container = this.liveArtifactCards ?? this.timeline.createDiv({ cls: "pi-phone-artifact-cards pi-phone-live-artifacts" });
    container.dataset.conversationId = id;
    this.liveArtifactCards = container;
    const existing = new Map(Array.from(container.querySelectorAll("button")).map((card) => [card.dataset.toolCallId, card]));
    for (const activity of calls.values()) {
      const { toolCallId, ready } = activity;
      if (ready && refs.has(JSON.stringify([ready.artifactId, ready.version]))) continue;
      const meta = activity.kind && ARTIFACT_KIND_META[activity.kind];
      const card = updatePhoneArtifactCard(container, existing.get(toolCallId), activity.title || "产出物",
        meta?.icon || "file-text", ready ? "待确认" : "正在创建",
        ready ? () => this.openArtifacts(ready) : undefined);
      card.dataset.toolCallId = toolCallId;
      if (ready) {
        card.dataset.artifactId = ready.artifactId;
        card.dataset.version = String(ready.version);
      }
      existing.delete(toolCallId);
    }
    for (const card of existing.values()) card.remove();
    if (!container.childElementCount) {
      container.remove();
      this.liveArtifactCards = undefined;
      return;
    }
    const replyRow = this.findArtifactReply(id);
    if (replyRow?.parentElement === this.timeline) {
      if (replyRow.nextElementSibling !== container) replyRow.after(container);
    } else {
      const status = this.timeline.querySelector(".pi-phone-result-status");
      if (status && container.nextElementSibling !== status) status.before(container);
      else if (!status && container.parentElement !== this.timeline) this.timeline.appendChild(container);
    }
  }

  private findArtifactReply(id: string) {
    const liveText = this.streams.get(id)?.text;
    if (liveText?.trim()) {
      return this.ensureStreamNode(id, liveText)?.row;
    }
    const current = this.conversation;
    const pending = this.pendingSends.get(id);
    const messages = current?.messages ?? [];
    const lastUser = messages.findLastIndex((message) => message.role === "user");
    const replyIndex = messages.slice(lastUser + 1).findLastIndex(
      (message) => message.role === "assistant" && Boolean(message.text.trim()),
    );
    if (replyIndex >= 0 && (!pending || (current && this.confirmedPendingSend(current, pending)))) {
      const index = lastUser + 1 + replyIndex + (current?.messageOffset ?? 0);
      return this.timeline.querySelector<HTMLElement>('[data-message-index="' + index + '"]') ?? undefined;
    }
  }

  private confirmedPendingSend(c: Conversation, pending: PendingSend) {
    const { operation, after } = pending;
    const offset = (c as Conversation & { messageOffset?: number }).messageOffset ?? 0;
    return c.messages.some((message, index) =>
      message.role === "user" &&
      (message.mobileOperationId === operation.operationId ||
        (!this.plugin.client.description?.mobileOperationIds &&
          !message.mobileOperationId && offset + index >= after &&
          message.origin === "mobile" &&
          (message.text === operation.text ||
            (!!operation.attachment && message.text.startsWith(operation.text + "\n\n"))))),
    );
  }
  private renderPendingSend(follow = false) {
    this.pendingSendRow?.remove();
    this.pendingSendRow = undefined;
    const c = this.conversation;
    if (!c) return;
    const pending = this.pendingSends.get(c.id);
    if (!pending) return;
    if (this.confirmedPendingSend(c, pending)) {
      this.pendingSends.delete(c.id);
      return;
    }
    const row = this.timeline.createDiv({ cls: "pi-message pi-message-user" });
    this.pendingSendRow = row;
    row.createDiv({ cls: "pi-message-bubble markdown-rendered", text: pending.operation.text });
    const streamRow = this.streamNodes.get(c.id)?.row;
    const status = this.timeline.querySelector(".pi-phone-result-status");
    (streamRow ?? this.liveArtifactCards ?? status)?.before(row);
    if (follow) this.timeline.scrollTop = this.timeline.scrollHeight;
  }
  private async runSlash(text: string) {
    const command = parseSlash(text);
    if (!command || command.name.startsWith("skill:")) return false;
    if (this.plugin.target === "cloud" && command.name !== "stop" && command.name !== "new") {
      new Notice("云端请直接用文字告诉总管你的需求");
      return true;
    }
    if ((this.commandPending && command.name !== "stop") || !this.slashMenu)
      return true;
    if (this.outbox()) {
      this.fail("请先确认上一条消息的发送结果，再使用命令");
      return true;
    }
    this.commandPending = true;
    const id = this.conversation?.id,
      generation = this.generation,
      agentId = this.agent?.id;
    const current = () =>
      this.generation === generation &&
      this.conversation?.id === id &&
      !this.closed;
    const draft = new CommandDraft(this.input, text, () => {
      this.saveDraft();
      this.controls();
      this.resizeInput();
    });
    try {
      this.slashMenu.close();
      await handleSlashUI(text, {
        menu: this.slashMenu,
        current,
        consume: (value) => draft.consume(value),
        feedback: (value) => new Notice(value),
        options: (kind) =>
          this.plugin.client.call("command.options", { id, kind }),
        history: async () => {
          const rows = await this.plugin.client.call<ConversationSummary[]>(
            "conversation.list",
            { agentId, includeArchived: true },
          );
          return rows.map((c) => ({
            label: c.title,
            description:
              (c.archive ? "已归档 · " : "") +
              describePreview(c.preview).preview,
            value: c.id,
            current: c.id === id,
          }));
        },
        resume: async (value) => {
          if (current() && this.input.value.trim() === text) {
            this.input.value = "";
            this.saveDraft();
          }
          if (current()) await this.openConversation(value);
        },
        input: (value) => {
          if (current()) {
            this.input.value = value;
            this.input.focus();
            this.saveDraft();
            this.controls();
            this.resizeInput();
          }
        },
        local: async (name) => {
          if (current() && this.input.value.trim() === text) {
            this.input.value = "";
            this.saveDraft();
          }
          if (name === "new") await this.newConversation();
          else if (name === "settings") this.plugin.openSettings();
          else if (name === "tasks")
            new Notice("任务看板请在电脑 Obsidian 中打开。");
          else if (name === "stop") {
            await this.plugin.client.mutation("chat.cancel", { id });
            this.queueRefresh();
          } else if (name === "copy") {
            const last = this.conversation
              ? [...this.conversation.messages]
                  .reverse()
                  .find((m) => m.role === "assistant")
              : undefined;
            if (!last)
              throw Error("当前已加载的消息里没有助手回复，请先加载更早消息");
            await navigator.clipboard.writeText(last.text);
            new Notice("已复制最后一条回答");
          }
        },
        execute: async (value) => {
          if (!current()) return;
          if (/^\/(?:session|status|pi)(?:\s|$)/i.test(value))
            return this.plugin.client.call<string>("command.inspect", {
              id,
              text: value,
            });
          await this.sendOrStop(true, value);
        },
      });
    } catch (error) {
      if (current()) {
        draft.restore();
        this.slashMenu.info(
          "命令未完成",
          error instanceof Error ? error.message : String(error),
        );
      }
    } finally {
      draft.dispose();
      this.commandPending = false;
      this.controls();
      this.resizeInput();
    }
    return true;
  }
  private async sendOrStop(skipCommand = false, commandText?: string) {
    if (!this.conversation || this.sending || this.homeMode) return;
    const id = this.conversation.id, generation = this.generation;
    const running = this.conversation.status === "running";
    const draft = this.input.value.trim();
    const guiding =
      running &&
      !skipCommand &&
      !commandText &&
      Boolean(draft) &&
      !this.attachment &&
      !this.imageAttachment &&
      !parseSlash(draft);
    if (running && !skipCommand && !guiding) {
      try {
        await this.plugin.client.mutation("chat.cancel", { id });
        this.queueRefresh();
      } catch (e) {
        this.fail(e);
      }
      return;
    }
    const command = parseSlash(this.input.value.trim());
    if (!skipCommand && command && !command.name.startsWith("skill:") &&
        (await this.runSlash(this.input.value.trim()))) return;
    if (this.sending || this.closed || this.generation !== generation || this.conversation?.id !== id)
      return;
    if (this.conversation.archive || this.conversation.background || this.conversation.execution) return;
    const pending = this.outbox();
    if (!pending && !guiding && this.pendingSends.has(id)) return;
    if (!pending && !(commandText ?? this.input.value.trim()) && !this.attachment && !this.imageAttachment) return;
    const operation: Outbox = pending ?? {
      operationId: remoteId(),
      id,
      text: commandText ?? (this.input.value.trim() || "请查看附件。"),
      attachment: commandText ? undefined : this.attachment,
      image: commandText ? undefined : this.imageAttachment,
      command: Boolean(commandText),
      ...(this.plugin.client.description?.artifactWorkspace === true ? { supportsArtifacts: true as const } : {}),
    };
    if (
      operation.text.length + (operation.attachment?.text.length ?? 0) >
      99_000
    ) {
      this.fail("消息与笔记过长，请精简后重试");
      return;
    }
    try {
      this.saveDraft();
      this.app.saveLocalStorage(this.plugin.localKey("outbox:" + id), operation);
    } catch (error) {
      this.fail("未能保存待发送内容，请检查手机存储空间：" + errorText(error));
      return;
    }
    this.sending = true;
    this.error = "";
    if (!operation.command && !this.pendingSends.has(id)) {
      const offset = (this.conversation as Conversation & { messageOffset?: number }).messageOffset ?? 0;
      const after = offset + this.conversation.messages.length;
      this.pendingSends.set(id, { operation, after });
      this.renderPendingSend(true);
    }
    this.controls();
    try {
      const result = await this.plugin.client.mutation(
        "chat.submit",
        {
          id,
          text: operation.text,
          attachment: operation.attachment,
          image: operation.image,
          supportsInteractions: true,
          supportsArtifacts: operation.supportsArtifacts,
        },
        operation.operationId,
      );
      if (result.status === "failed" || result.status === "uncertain")
        throw Error(result.error || "任务结果待确认，请查看历史");
      this.accepted(operation);
      if (result.status === "completed") {
        const local = this.pendingSends.get(id);
        if (local?.operation.operationId === operation.operationId) local.finished = true;
      }
      if (!this.closed && this.conversation?.id === id && !this.homeMode)
        await this.refreshConversation();
    } catch (e) {
      this.pendingSends.delete(id);
      this.sending = false;
      if (!this.closed && this.conversation?.id === id) {
        this.fail(e);
        this.renderMessages();
      }
      if (skipCommand) throw e;
    } finally {
      this.sending = false;
      this.controls();
    }
  }
  private accepted(operation: Outbox, clearDraft = true) {
    if (this.conversation?.id === operation.id && this.timeline.querySelector(".pi-phone-outbox-warning"))
      this.messagesDirty = true;
    if (
      clearDraft &&
      this.conversation?.id === operation.id &&
      (this.input.value.trim() === operation.text ||
        (!this.input.value.trim() && operation.text === "请查看附件。"))
    ) {
      this.input.value = "";
      this.resizeInput();
      if (!operation.command) this.attachment = undefined;
      if (!operation.command) this.imageAttachment = undefined;
      this.saveDraft();
    }
    // Save the draft first. A crash between these writes retains the stable
    // operation ID, so recovering an acknowledgement cannot replay the task.
    this.app.saveLocalStorage(
      this.plugin.localKey("outbox:" + operation.id),
      null,
    );
  }
  private async checkOutbox() {
    const operation = this.outbox();
    if (!operation) return;
    try {
      const state = await this.plugin.client.call("operation.get", {
        id: operation.operationId,
      });
      if (state.status === "failed" || state.status === "uncertain") {
        this.accepted(operation, false);
        this.fail(state.error || "请查看对话确认结果");
      } else {
        this.accepted(operation);
        this.error =
          "已接收 · " +
          (state.status === "completed" ? "任务完成" : "正在处理");
      }
      await this.refreshConversation();
    } catch (e) {
      this.fail(e);
    }
    this.controls();
  }
  private resizeInput() {
    if (this.nativeSizing || !this.input) return;
    if (!this.input.value) { this.input.style.height = ""; return; }
    this.input.style.height = "auto";
    this.input.style.height =
      Math.min(120, Math.max(38, this.input.scrollHeight)) + "px";
  }
  private setScreen(home: boolean) {
    this.slashMenu?.close();
    this.homeSlash?.close();
    if(home)for(const view of this.delegationViews.values())view.closeDetail(true);
    this.homeMode = home;
    if (!home) {
      this.contactFeedback?.reset();
      this.contactMotion?.reset();
      this.today?.close(false);
    }
    if (!home) {
      this.prefetchRevision++;
      this.pendingRecentPrefetch = false;
    }
    this.home.hidden = !home;
    this.timeline.hidden = home;
    this.footer.hidden = home;
    this.contentEl.toggleClass("is-home", home);
    this.updateScrollButton();
    this.renderHeader();
    this.controls();
  }
  private async showHome() {
    this.saveDraft();
    // Invalidate pending agent/conversation fetches when returning to the list.
    this.generation++;
    this.setScreen(true);
    const client = this.plugin.client;
    if (!client.description && !client.credential) {
      this.welcome();
      return;
    }
    if (!this.summariesLoaded) this.cachedContacts = readContacts(this.app, client.credential);
    this.renderHome();
    if (client.connected && client.description) void this.refreshHome();
  }
  navigateBack() {
    for(const view of this.delegationViews.values())if(view.closeDetail())return;
    // Overlays are above the chat and must close before navigating the page.
    const modal = Array.from(document.querySelectorAll<HTMLElement>(".modal-container"))
      .filter((el) => el.isConnected && !el.hidden).pop();
    if (modal) {
      modal.querySelector<HTMLElement>(".modal-close-button, .modal-header-button")?.click();
      return;
    }
    if (this.settings) {
      this.closeSettings();
      return;
    }
    if (this.today?.navigateBack()) return;
    const menu = document.querySelector<HTMLElement>(".menu");
    if (menu) {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return;
    }
    if (this.contentEl.querySelector(".pi-slash-menu:not([hidden])")) {
      this.slashMenu?.close();
      this.homeSlash?.close();
      return;
    }
    if (!this.homeMode) {
      void this.showHome();
      return;
    }
    if (!this.homeSearch.parentElement?.hidden) this.closeSearch();
    else if (this.directoryMode) this.toggleDirectory();
    else void this.plugin.leaveChat();
  }
  private closeSearch() {
    this.homeSearch.blur();
    this.homeSearch.value = "";
    this.homeSearch.parentElement!.hidden = true;
    this.visibleChats = 40;
    this.renderHome();
  }
  private toggleDirectory() {
    this.directoryMode = !this.directoryMode;
    this.homeSearch.placeholder = this.directoryMode ? "搜索助手" : "搜索聊天标题或摘要";
    this.homeList.scrollTop = 0;
    this.renderHeader();
    this.closeSearch();
  }
  private queueHomeRefresh() {
    if (this.homeRefreshTimer) return;
    this.homeRefreshTimer = setTimeout(() => {
      this.homeRefreshTimer = undefined;
      if (this.homeMode) void this.refreshHome();
    }, 120);
  }
  private async refreshHome() {
    if (!this.plugin.client.connected || !this.plugin.client.description) return;
    clearTimeout(this.homeRefreshTimer);
    this.homeRefreshTimer = undefined;
    if (this.today?.isOpen) this.today.refresh();
    if (this.loadingHome) {
      this.refreshPending = true;
      return;
    }
    this.loadingHome = true;
    const revision = ++this.homeRevision;
    try {
      const list =
        await this.plugin.client.call<ConversationSummary[]>(
          "conversation.list",
        );
      if (this.closed || revision !== this.homeRevision) return;
      const changed = !!this.homeFailure || !this.summariesLoaded || !sameConversationData(this.summaries, list);
      if (this.homeFailure && this.homeMode) this.error = "";
      this.homeFailure = "";
      if (changed) this.summaries = list;
      this.summariesLoaded = true;
      if (this.homeMode && (changed || (this.homeDay && this.homeDay !== new Date().toDateString()))) this.renderHomeWhenStill();
      if (changed && this.homeMode && !this.settings && !this.today?.isOpen) this.prefetchRecent(list);
    } catch (error) {
      if (!this.closed && revision === this.homeRevision && this.homeMode) {
        this.homeFailure = "聊天加载失败，请重试";
        this.renderHomeWhenStill();
        this.fail(error);
      }
    } finally {
      if (revision === this.homeRevision) {
        this.loadingHome = false;
        if (this.refreshPending && this.homeMode && !this.closed) this.queueHomeRefresh();
        this.refreshPending = false;
      }
    }
  }
  private prefetchRecent(list: ConversationSummary[]) {
    const revision = ++this.prefetchRevision;
    this.pendingRecentPrefetch = Boolean(this.contactMotion?.scrolling);
    if (this.pendingRecentPrefetch) return;
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const item of list === this.summaries ? this.orderedChats() : recentChats(list)) {
      const key = this.plugin.target === "cloud" ? new Date(item.updatedAt).toDateString() : item.agentId;
      if (seen.has(key)) continue;
      seen.add(key);
      ids.push(item.id);
      if (ids.length === 2) break;
    }
    setTimeout(async () => {
      for (const id of ids) {
        if (this.closed || !this.homeMode || this.settings || this.today?.isOpen || revision !== this.prefetchRevision) return;
        if (this.contactMotion?.scrolling) {
          this.pendingRecentPrefetch = true;
          return;
        }
        try { await this.conversationCache.prefetch(id); } catch { /* A tap will retry. */ }
      }
    }, 180);
  }
  private renderHomeWhenStill() {
    if (this.settings || this.contactMotion?.scrolling) this.pendingHomeRender = true;
    else this.renderHome();
  }
  private homeHero?: HTMLButtonElement;
  private selectedHomeAgent?: string;
  private selectHomeAgent(id: string) {
    if (this.selectedHomeAgent === id) return;
    this.selectedHomeAgent = id;
    this.app.saveLocalStorage(this.plugin.localKey("selected-agent"), id);
  }
  private homeDay = "";
  private dayLabel(date: Date, today = new Date()) {
    if (isNaN(date.getTime())) return "日期未知";
    if (date.toDateString() === today.toDateString()) return "今天";
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "昨天";
    return (date.getFullYear() === today.getFullYear() ? "" : date.getFullYear() + "年") +
      (date.getMonth() + 1) + "月" + date.getDate() + "日";
  }
  private updateHero(hidden: boolean) {
    const hero = this.homeHero;
    if (!hero) return;
    const agent = this.composerAgent();
    hero.hidden = hidden || !agent;
    if (!agent || hero.hidden) return;
    const key = JSON.stringify([agent.id, agent.name]);
    if (hero.dataset.identity === key) return;
    hero.dataset.identity = key;
    hero.empty();
    this.avatars.render(hero, agent);
    hero.createSpan({ text: agent.name });
    hero.setAttribute("aria-label", "继续与" + agent.name + "聊天");
  }
  private renderHome() {
    if (!this.homeList) return;
    this.pendingHomeRender = false;
    if (this.homeContacts.parentElement !== this.homeList) {
      this.homeList.empty();
      this.homeList.append(this.homeContacts);
    }
    const query = this.homeSearch.value.trim().toLocaleLowerCase();
    const latestMap = this.directoryMode ? latestByAgent(this.summaries) : new Map<string, ConversationSummary>();
    const latest = (id: string) => latestMap.get(id);
    const agents = [
      ...(this.plugin.client.description?.agents ?? this.cachedContacts),
    ] as AgentRecord[];
    if (this.directoryMode && this.plugin.client.description) agents.sort(
      (a, b) =>
        Number(b.role === "manager") - Number(a.role === "manager") ||
        (latest(b.id)?.updatedAt ?? "").localeCompare(
          latest(a.id)?.updatedAt ?? "",
        ) ||
        a.name.localeCompare(b.name, "zh-CN"),
    );
    const client = this.plugin.client;
    if (client.description && !this.summariesLoaded && this.cachedContacts.length) {
      const order = new Map(this.cachedContacts.map((agent, i) => [agent.id, i]));
      agents.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
    }
    if (client.connected && client.description && !query && !this.directoryMode) {
      if (!sameConversationData(this.cachedContacts, agents)) saveContacts(this.app, client.credential, agents);
      this.cachedContacts = agents;
    }
    this.homeAgents = new Map(agents.map(agent => [agent.id, agent]));
    const chats = !this.directoryMode;
    const cloud = this.plugin.target === "cloud";
    const now = new Date();
    this.homeDay = now.toDateString();
    this.updateHero(!chats || !!query);
    const seen = new Set<string>();
    this.homeRows.setAttribute("aria-label", !chats ? "通讯录" : query ? "搜索结果" : cloud ? "按天查看聊天" : "按助手查看聊天");
    this.homePinned = chats ? [] : this.pinnedAgents(agents);
    const featured = query ? [] : this.homePinned;
    const featuredIds = new Set(featured.map(agent => agent.id));
    this.updatePins(featured, latest);
    const rows = this.homeRows;
    const items: HTMLElement[] = [];
    const entries: { id: string; agent: AgentRecord; summary?: ConversationSummary; label?: string }[] = [];
    let more = false;
    if (chats) {
      for (const summary of this.orderedChats()) {
        if (query && !summary.title?.toLocaleLowerCase().includes(query) &&
            !summary.preview?.toLocaleLowerCase().includes(query)) continue;
        const agent = this.homeAgents.get(summary.agentId);
        if (!agent) continue;
        if (!query) {
          const date = new Date(summary.updatedAt);
          const id = cloud ? "day:" + date.toDateString() : "agent:" + agent.id;
          if (seen.has(id)) continue;
          if (entries.length >= this.visibleChats) { more = true; break; }
          seen.add(id);
          entries.push({id, agent, summary, label: cloud ? this.dayLabel(date, now) : agent.name});
          continue;
        }
        if (entries.length >= this.visibleChats) { more = true; break; }
        entries.push({ id: summary.id, agent, summary });
      }
      if (!cloud && !query && client.description) {
        for (const agent of agents) {
          const id = "agent:" + agent.id;
          if (seen.has(id)) continue;
          if (entries.length >= this.visibleChats) { more = true; break; }
          entries.push({id, agent});
        }
      }
    } else {
      const matches = agents.filter(
        (agent) =>
          !featuredIds.has(agent.id) && (!query ||
          [agent.name, agent.description, ...agentFolders(agent), latest(agent.id)?.preview ?? ""]
            .join(" ")
            .toLocaleLowerCase()
            .includes(query)),
      );
      const recent = matches
        .filter((agent) => latest(agent.id))
        .sort((a, b) =>
          latest(b.id)!.updatedAt.localeCompare(latest(a.id)!.updatedAt),
        );
      const others = matches.filter((agent) => !latest(agent.id));
      for (const agent of [...recent, ...others])
        entries.push({ id: agent.id, agent, summary: latest(agent.id) });
    }
    const visible = new Set(entries.map(entry => entry.id));
    for (const id of this.homeEntries.keys()) {
      if (!visible.has(id)) this.homeEntries.delete(id);
    }
    const day = new Date().toDateString();
    for (const {id, agent, summary, label} of entries) {
      const key = JSON.stringify([
        Boolean(client.description), agent.name, agent.description, formatAgentScope(agent), summary?.preview, summary?.status,
        summary?.updatedAt, summary && day, chats && summary?.title, agent.id, summary?.source, label, summary?.id,
      ]);
      const previous = this.homeEntries.get(id);
      const entry = previous?.key === key
        ? previous
        : { key, button: this.renderContact(rows, agent, summary, chats && !!summary, label ? {id, label} : undefined) };
      this.homeEntries.set(id, entry);
      items.push(entry.button);
    }
    if (more) {
      const next = rows.createEl("button", {text:"显示更多聊天",cls:"pi-show-chats"});
      next.onclick = () => { this.visibleChats += 40; this.renderHome(); };
      items.push(next);
    }
    const loading = chats ? !this.homeFailure && !this.summariesLoaded && (client.connected || client.isConnecting)
      : !agents.length && !client.description && client.isConnecting;
    this.homeRows.classList.toggle("is-loading-contacts", loading);
    this.homeRows.setAttribute("aria-busy", String(loading));
    const empty = chats
      ? entries.length ? "" : this.homeFailure ? this.homeFailure : loading ? "正在读取最近聊天…" : !client.connected ? "连接后显示最近聊天"
        : query ? "没有找到匹配的聊天" : "还没有聊天，点右上角开始新对话"
      : !agents.length && !client.description ? (loading ? "" : "连接后显示助手")
      : !agents.length ? "还没有助手，请先在电脑打开 Obot。"
      : query && !entries.length ? "没有找到，试试助手名字或聊天内容。" : "";
    if (empty) {
      this.homeEmpty ??= rows.createDiv({ cls: "pi-phone-empty" });
      if (this.homeEmpty.textContent !== empty) this.homeEmpty.setText(empty);
      items.push(this.homeEmpty);
    }
    const retained = new Set(items);
    for (const child of Array.from(rows.children)) {
      if (!retained.has(child as HTMLElement)) child.remove();
    }
    let next = rows.firstElementChild;
    for (const item of items) {
      if (item === next) next = next.nextElementSibling;
      else rows.insertBefore(item, next);
    }
    this.avatars.refresh(this.homeContacts, agents);
    this.contactMotion?.sync();
    this.controls();
  }
  private updatePins(
    featured: AgentRecord[],
    latest: (id: string) => ConversationSummary | undefined,
  ) {
    const key = JSON.stringify(featured.map(agent =>
      [agent.id, agent.name, latest(agent.id)?.status === "running"]));
    if (key === this.homePins?.key) return;
    this.homePins?.grid.remove();
    this.homePins = undefined;
    if (!featured.length) return;
    const grid = this.homeContacts.createDiv({
      cls: "pi-phone-favorites",
      attr: { "aria-label": "固定助手，长按调整", "data-count": String(featured.length) },
    });
    this.homeRows.before(grid);
    this.homePins = { key, grid };
    for (const [index, agent] of featured.entries()) {
      const running = latest(agent.id)?.status === "running";
      const button = grid.createEl("button", {
        cls: "pi-phone-favorite",
        attr: {
          type: "button",
          "aria-label": "与" + agent.name + "聊天，长按调整固定" + (running ? "，正在处理" : ""),
        },
      });
      const avatar = button.createSpan({ cls: "pi-phone-pin-avatar" });
      this.avatars.render(avatar, agent);
      if (index === 0)
        setIcon(avatar.createSpan({ cls: "pi-phone-pin-star", attr: { "aria-hidden": "true" } }), "star");
      avatar.classList.toggle("is-running", running);
      button.createSpan({ cls: "pi-pin-name", text: agent.name });
      this.bindContact(button, agent.id);
    }
  }
  private renderContact(
    parent: HTMLElement,
    agent: AgentRecord,
    summary: ConversationSummary | undefined,
    chat = false,
    group?: { id: string; label: string },
  ) {
    const conversationId = chat ? summary?.id : undefined;
    const name = group?.label ?? (chat ? summary?.title?.trim() || "未命名对话" : agent.name);
    const brief = summary
      ? describePreview(summary.preview, summary.status === "running")
      : undefined;
    const running = summary?.status === "running";
    const scopeText = formatAgentScope(agent);
    const preview = !this.plugin.client.description ? "\u00a0" : running
      ? "正在处理…"
      : brief?.preview || (chat && summary ? sourceName(summary.source) : agent.description) ||
        (scopeText ? "负责 " + scopeText : "帮你处理笔记与日常任务");
    const button = parent.createEl("button", {
      cls: "pi-phone-contact",
      attr: { type: "button", "aria-label": chat ? "打开对话 " + name : "与" + name + "聊天" },
    });
    button.dataset.agentId = agent.id;
    this.avatars.render(button, agent);
    const body = button.createDiv({ cls: "pi-phone-contact-body" });
    const title = body.createDiv({ cls: "pi-phone-contact-title" });
    title.createEl("strong", { text: name });
    if (summary)
      title.createEl("time", {
        text: group && this.plugin.target === "cloud"
          ? new Date(summary.updatedAt).toLocaleTimeString("zh-CN", {hour:"2-digit", minute:"2-digit"})
          : this.relativeTime(summary.updatedAt),
        attr: { datetime: summary.updatedAt },
      });
    const detail = body.createDiv({ cls: "pi-phone-contact-preview" });
    if (running) {
      detail.addClass("is-running");
      detail.createSpan({ cls: "pi-phone-live-dot", attr: { "aria-hidden": "true" } });
    }
    detail.createSpan({ text: preview });
    if (group) button.dataset.group = group.id;
    if (conversationId) {
      button.dataset.conversationId = conversationId;
      button.addEventListener("click", () => void this.selectAgent(agent, false, conversationId));
    } else this.bindContact(button, agent.id);
    return button;
  }
  private bindContact(button: HTMLButtonElement, agentId: string) {
    this.pinGesture(button, () => {
      const agent = this.homeAgents.get(agentId);
      if (agent) this.pinMenu(agent, this.homePinned);
    });
    button.addEventListener("click", () => {
      const agent = this.homeAgents.get(agentId);
      if (agent) void this.selectAgent(agent);
    });
  }
  private composerAgent() {
    const agents = (this.plugin.client.description?.agents ?? this.cachedContacts) as AgentRecord[];
    if (!agents.length) return undefined;
    this.selectedHomeAgent ??= this.app.loadLocalStorage(this.plugin.localKey("selected-agent")) || "";
    return agents.find(agent => agent.id === this.selectedHomeAgent)
      ?? agents.find(agent => agent.role === "manager") ?? agents[0];
  }
  private resizeHomeInput() {
    if (this.nativeSizing || !this.homeInput) return;
    if (!this.homeInput.value) { this.homeInput.style.height = ""; return; }
    this.homeInput.style.height = "auto";
    this.homeInput.style.height =
      Math.min(120, Math.max(38, this.homeInput.scrollHeight)) + "px";
  }
  private async sendFromHome() {
    const text = this.homeInput.value.trim();
    const agent = this.composerAgent();
    if (!text || !agent || !this.plugin.client.description || this.sending || this.submittingFromHome || !this.plugin.client.connected) return;
    this.submittingFromHome = true;
    this.homeSlash?.close();
    this.controls();
    try {
      await this.selectAgent(agent);
      const conversation = this.conversation;
      if (this.closed || this.homeMode || !conversation || conversation.agentId !== agent.id) return;
      const existingDraft = this.input.value.trim();
      this.input.value = [this.input.value, text].filter(Boolean).join("\n");
      this.saveDraft();
      this.homeInput.value = "";
      this.resizeInput();
      if (!existingDraft && !conversation.archive && conversation.status !== "running" && !this.outbox())
        await this.sendOrStop();
    } finally {
      this.submittingFromHome = false;
      this.resizeHomeInput();
      this.controls();
    }
  }
  private pinnedAgents(agents: AgentRecord[]) {
    const stored = this.app.loadLocalStorage(
      this.plugin.localKey("pinned-agents"),
    );
    const ids = Array.isArray(stored)
      ? [
          ...new Set(
            stored.filter((id): id is string => typeof id === "string"),
          ),
        ].slice(0, 3)
      : [...agents]
          .sort(
            (a, b) =>
              Number(b.role === "manager") - Number(a.role === "manager") ||
              a.name.localeCompare(b.name, "zh-CN"),
          )
          .slice(0, 1)
          .map((a) => a.id);
    return ids
      .map((id) => agents.find((a) => a.id === id))
      .filter((a): a is AgentRecord => Boolean(a));
  }
  private savePins(ids: string[]) {
    try {
      const value = [...new Set(ids)].slice(0, 3);
      this.app.saveLocalStorage(this.plugin.localKey("pinned-agents"), value);
      this.renderHome();
    } catch (error) {
      new Notice("固定助手未保存：" + errorText(error));
    }
  }
  private pinMenu(agent: AgentRecord, featured: AgentRecord[]) {
    const sheet = new PhoneSheet(this.app, agent.name);
    const ids = featured.map((item) => item.id);
    if (ids.includes(agent.id)) {
      sheet.action("pin-off", "取消固定到顶部", () => this.savePins(ids.filter((id) => id !== agent.id)));
    } else if (ids.length < 3) {
      sheet.action("pin", "固定到顶部", () => this.savePins([...ids, agent.id]));
    } else {
      featured.forEach((current, index) => {
        sheet.action("pin", "替换「" + current.name + "」", () =>
          this.savePins(ids.map((id, i) => i === index ? agent.id : id)));
      });
    }
    sheet.open();
  }
  private pinGesture(
    button: HTMLButtonElement,
    showMenu: () => void,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined,
      suppressClick = false,
      x = 0,
      y = 0;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
    };
    const open = () => {
      cancel();
      suppressClick = true;
      if (button.isConnected && !this.closed)
        showMenu();
    };
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (!suppressClick) open();
    });
    button.addEventListener("pointerdown", (event) => {
      cancel();
      suppressClick = false;
      if (event.pointerType === "mouse" || event.button !== 0) return;
      x = event.clientX;
      y = event.clientY;
      timer = setTimeout(open, 500);
    });
    button.addEventListener("pointermove", (event) => {
      if (Math.hypot(event.clientX - x, event.clientY - y) > 10) cancel();
    });
    for (const name of ["pointerup", "pointercancel", "pointerleave"])
      button.addEventListener(name, cancel);
    button.addEventListener(
      "click",
      (event) => {
        if (suppressClick) {
          suppressClick = false;
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  }
  private relativeTime(value: string) {
    const date = new Date(value),
      now = new Date();
    if (date.toDateString() === now.toDateString())
      return date.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return "昨天";
    return date.toLocaleDateString("zh-CN", {
      month: "numeric",
      day: "numeric",
    });
  }
  private openArtifacts(entry?: { artifactId: string; version?: number }) {
    const id = this.conversation?.id;
    if (!id || !this.plugin.client.description?.artifactWorkspace || this.artifacts) return;
    this.artifacts = new PhoneArtifactView(
      this.app, id, (method, params) => this.plugin.client.call(method, params), entry,
      () => { this.artifacts = undefined; },
    );
    this.artifacts.open();
  }
  private chatMenu() {
    const sheet = new PhoneSheet(this.app, this.agent?.name ?? "聊天操作");
    sheet.action("square-pen", "新聊天", () => void this.newConversation());
    sheet.action("history", this.plugin.target === "cloud" ? "聊天历史" : "聊天历史与归档", () => this.history());
    if (this.conversation?.id && this.plugin.client.description?.artifactWorkspace)
      sheet.action("files", "聊天产物", () => this.openArtifacts());
    sheet.action("contact-round", "助手资料", () => this.profile());
    sheet.action("settings", "设置与连接", () => this.openSettings());
    sheet.open();
  }
  private homeMenu() {
    const sheet = new PhoneSheet(this.app, this.plugin.target === "cloud" ? "Obot · 云端" : "Obot · 电脑");
    sheet.action("settings", "设置与连接", () => this.openSettings());
    sheet.action("search", this.directoryMode ? "搜索助手" : "搜索聊天", () => {
      this.homeSearch.parentElement!.hidden = false;
      this.homeList.scrollTop = 0;
      this.homeSearch.focus();
    });
    sheet.action(this.directoryMode ? "messages-square" : "users", this.directoryMode ? "最近聊天" : "助手列表", () => this.toggleDirectory());
    if (this.plugin.target !== "cloud")
      sheet.action("list-checks", "今天", () => this.today?.open());
    sheet.action("book-open", "返回 Obsidian 笔记", () => void this.plugin.leaveChat());
    if (this.plugin.target !== "cloud") sheet.action("paperclip", "添加本地文件", () => this.homeFileInput.click());
    sheet.open();
  }
  private openSettings() {
    if (this.settings) return;
    this.settingsTrigger = this.header.querySelector<HTMLElement>(
      this.homeMode ? ".pi-phone-account" : ".pi-phone-identity",
    ) ?? undefined;
    this.settings = this.contentEl.createDiv({ cls: "pi-phone-settings-screen" });
    const header = this.settings.createDiv({ cls: "pi-phone-settings-header" });
    iconButton(header, "chevron-left", "返回", () => this.closeSettings(), "pi-phone-round");
    const page = this.settings.createDiv();
    this.disposeSettings = renderPhoneSettings(page, this.plugin, () => {
      this.closeSettings();
      void this.showHome();
    });
    this.contentEl.addClass("is-settings");
    this.avatars.clearChat();
    header.querySelector("button")?.focus();
  }
  private closeSettings() {
    const wasOpen = Boolean(this.settings);
    this.disposeSettings?.();
    this.disposeSettings = undefined;
    this.settings?.remove();
    this.settings = undefined;
    this.contentEl.removeClass("is-settings");
    if (wasOpen && !this.closed && this.homeMode && this.pendingHomeRender) this.renderHome();
    if (wasOpen && !this.closed && !this.homeMode) {
      if (this.messagesDirty) this.renderMessages();
      const id = this.conversation?.id;
      if (id && this.streams.get(id)?.text) {
        this.ensureStreamNode(id);
        this.dirtyStreams.add(id);
        this.flushStreams();
      }
      this.updateResponseStatus();
    }
    this.settingsTrigger?.focus();
    this.settingsTrigger = undefined;
  }
  private connectionInfo() {
    const modal = new PhoneSheet(this.app, this.plugin.target === "cloud" ? "云端" : "我的电脑");
    modal.contentEl.createEl("p", {
      text: this.plugin.client.description?.vaultName ?? "尚未连接",
    });
    modal.contentEl.createEl("p", {
      cls: "pi-muted",
      text: this.plugin.client.status,
    });
    modal.contentEl.createEl("p", {
      cls: "pi-muted",
      text: this.plugin.target === "cloud" ? "云端独立运行，支持文字聊天。" : "任务在电脑执行。电脑上的 Obsidian 需要保持打开。",
    });
    const button = modal.contentEl.createEl("button", { text: "连接设置" });
    button.addEventListener("click", () => {
      modal.close();
      this.openSettings();
    });
    modal.open();
  }
  private startChat() {
    if (!this.plugin.client.description) {
      new Notice(this.plugin.client.isConnecting ? "正在连接…" : "尚未连接，请重试");
      return;
    }
    const modal = new PhoneSheet(this.app, "开始新聊天");
    modal.modalEl.addClass("pi-phone-picker");
    modal.contentEl.addClass("pi-phone-contacts");
    const searchWrap = modal.contentEl.createDiv({ cls: "pi-phone-picker-search" });
    setIcon(searchWrap.createSpan(), "search");
    const search = searchWrap.createEl("input", {
      type: "search",
      attr: { placeholder: "搜索助手", "aria-label": "搜索助手" },
    });
    const list = modal.contentEl.createDiv({ cls: "pi-phone-picker-list" });
    const render = () => {
      list.empty();
      for (const agent of (this.plugin.client.description?.agents ??
        []) as AgentRecord[]) {
        if (
          !(agent.name + agent.description + agentFolders(agent).join(" ")).includes(
            search.value.trim(),
          )
        )
          continue;
        const row = list.createEl("button", {
          cls: "pi-phone-contact",
          attr: { "aria-label": "与" + agent.name + "聊天" },
        });
        row.toggleClass("is-active", agent.id === this.agent?.id);
        this.avatars.render(row, agent);
        const identity = row.createDiv({ cls: "pi-phone-contact-body" });
        identity.createEl("strong", {
          cls: "pi-phone-picker-name",
          text: agent.name,
        });
        identity.createDiv({
          cls: "pi-muted pi-phone-contact-preview",
          text: agent.description || formatAgentScope(agent) || "总管",
        });
        row.addEventListener("click", () => {
          modal.close();
          void this.selectAgent(agent, true);
        });
      }
    };
    search.addEventListener("input", render);
    render();
    modal.open();
    return modal;
  }
  private profile() {
    if (!this.agent) return;
    const agent = this.agent as AgentRecord & { permissions?: AgentPermissions };
    const conversation = this.conversation;
    const modal = new PhoneSheet(this.app, "助手资料");
    modal.contentEl.addClass("pi-phone-profile");
    this.avatars.render(modal.contentEl, agent);
    modal.contentEl.createEl("h3", { text: agent.name });
    modal.contentEl.createEl("p", { text: agent.description, cls: "pi-phone-profile-description" });
    modal.contentEl.createEl("p", { text: "负责目录：" + (formatAgentScope(agent) || "总管") });
    const modelSection = modal.contentEl.createDiv({ cls: "pi-phone-model-setting" });
    modal.contentEl.createEl("p", {
      text:
        "Skills：" +
        (agent.skills.join("、") || "未授权") +
        " · MCP 工具：" +
        agent.mcpTools.length,
    });
    const permissions = agent.permissions;
    if (permissions)
      modal.contentEl.createEl("p", {
        text:
          "文件范围：" +
          (
            {
              folder: "助手目录",
              vault: "电脑知识库",
              computer: "电脑文件",
            } as any
          )[permissions.files] +
          " · " +
          (permissions.write ? "可修改" : "只读") +
          " · " +
          (permissions.commands ? "可执行命令" : "命令未开放"),
      });
    const prompt = modal.contentEl.createEl("details");
    prompt.createEl("summary", { text: "提示词" });
    prompt.createEl("p", { text: agent.prompt || "默认提示词" });
    modal.contentEl.createEl("p", {
      cls: "pi-muted",
      text: "以上能力在电脑执行，权限与连接配置请在电脑管理。",
    });
    modal.open();
    renderAssistantModel(
      modelSection, this.plugin.client, agent,
      conversation && !conversation.archive && conversation.agentId === agent.id
        ? {
            separateModel: Boolean(conversation.modelOverride && conversation.modelOverride !== "inherit"),
            openPicker: () => {
              if (this.closed || this.conversation?.id !== conversation.id) return;
              if (this.conversation.status === "running" || this.sending) {
                new Notice("请等当前消息处理完，再更改这条聊天的模型");
                return;
              }
              modal.close();
              void this.runSlash("/model");
            },
          }
        : undefined,
    );
  }
  openHistoryItem(item: ConversationSummary) {
    const agent = this.homeAgents.get(item.agentId);
    if (this.homeMode && agent) void this.selectAgent(agent, false, item.id);
    else void this.openConversation(item.id);
  }
  private history() {
    if (this.agent) new PhoneHistory(this, this.agent).open();
  }
  private openChatNoteLink(event: MouseEvent) {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a.internal-link");
    if (!link) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const path = link.dataset.href || link.getAttribute("href");
    if (path) void this.readNote(path);
  }
  async readNote(path: string, resultAgentId?: string) {
    const agent = resultAgentId ? undefined : this.plugin.client.description?.agents.find(
      (a: AgentRecord) => a.path === path,
    );
    if (agent) {
      await this.selectAgent(agent);
      return;
    }
    const modal = new PhoneSheet(this.app, "电脑笔记 · 只读");
    const body = modal.contentEl.createDiv({
      cls: "markdown-rendered pi-phone-note",
    });
    body.setText("正在从电脑读取…");
    const component = new Component();
    component.load();
    modal.onClose = () => component.unload();
    body.addEventListener(
      "click",
      (event) => {
        const target = (event.target as HTMLElement).closest<HTMLAnchorElement>(
          "a.internal-link",
        );
        if (target) {
          event.preventDefault();
          event.stopImmediatePropagation();
          void this.readNote(
            target.dataset.href || target.getAttribute("href") || "",
            resultAgentId,
          );
        }
      },
      true,
    );
    modal.open();
    try {
      const value = await this.plugin.client.call("note.read", {
        path,
        agentId: resultAgentId ?? this.agent?.id,
      });
      body.empty();
      modal.titleEl.setText("电脑笔记 · " + value.path);
      await MarkdownRenderer.render(
        this.app,
        safeMarkdown(value.content),
        body,
        "",
        component,
      );
    } catch (e) {
      body.setText(String(e));
    }
  }
}

class PhoneHistory extends PhoneSheet {
  private archived = false;
  private list: ConversationSummary[] = [];
  private limit = 100;
  private search = "";
  private closed = false;
  constructor(
    private view: MobileChatView,
    private agent?: AgentRecord,
  ) {
    super(view.app, "聊天历史");
  }
  onOpen() {
    void this.refresh();
  }
  onClose() {
    this.closed = true;
  }
  private async refresh() {
    try {
      this.contentEl.setText("正在读取聊天历史…");
      this.list = await this.view.plugin.client.call("conversation.list", {
        agentId: this.agent?.id,
        includeArchived: true,
      });
      if (!this.closed) this.render();
    } catch (e) {
      if (!this.closed) this.contentEl.setText(String(e));
    }
  }
  private render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("pi-history-modal");
    const cloud = this.view.plugin.target === "cloud";
    const primaryFolder = this.agent && agentFolders(this.agent)[0];
    el.createEl("p", {
      cls: "pi-muted",
      text:
        cloud ? "云端聊天记录" : !this.agent ? "全部助手的聊天记录" : "归档为 Markdown，保存在电脑「" +
        (primaryFolder ? primaryFolder + "/" : "") +
        "聊天归档」。",
    });
    const tabs = el.createDiv({ cls: "pi-history-tabs" });
    for (const archived of [false, true]) {
      const button = tabs.createEl("button", {
        text: archived ? "已归档" : "未归档",
        attr: { "aria-pressed": String(archived === this.archived) },
      });
      button.addEventListener("click", () => {
        this.archived = archived;
        this.limit = 100;
        this.render();
      });
    }
    const search = el.createEl("input", {
      type: "search",
      attr: { "aria-label": "搜索聊天历史", placeholder: "搜索聊天" },
    });
    search.value = this.search;
    const rows = el.createDiv({ cls: "pi-history-list" });
    const renderRows = () => {
      rows.empty();
      const filtered = this.list.filter(
        (c) =>
          Boolean(c.archive) === this.archived &&
          (c.title + c.preview + sourceName(c.source)).includes(this.search),
      );
      if (!filtered.length)
        rows.createEl("p", { cls: "pi-muted", text: "没有匹配的对话" });
      for (const item of filtered.slice(0, this.limit)) {
        const row = rows.createDiv({ cls: "pi-history-row" });
        const open = row.createEl("button", { cls: "pi-history-open" });
        open.createSpan({ cls: "pi-history-title", text: item.title });
        open.createSpan({
          cls: "pi-history-meta",
          text:
            sourceName(item.source) +
            " · " +
            item.messageCount +
            " 条 · " +
            new Date(item.updatedAt).toLocaleString(),
        });
        open.createSpan({
          cls: "pi-history-preview",
          text: describePreview(item.preview).preview || item.preview,
        });
        open.addEventListener("click", () => {
          this.close();
          this.view.openHistoryItem(item);
        });
        if (cloud) continue;
        const archive = row.createEl("button", {
          cls: "pi-history-archive",
          text: item.archive ? "阅读笔记" : "归档",
        });
        archive.disabled = item.status === "running";
        archive.addEventListener("click", () => {
          if (item.archive) {
            this.close();
            void this.view.readNote(item.archive.path);
            return;
          }
          archive.disabled = true;
          const key = this.view.plugin.localKey("archive-operation:" + item.id);
          const operationId = this.app.loadLocalStorage(key) || remoteId();
          this.app.saveLocalStorage(key, operationId);
          void this.view.plugin.client
            .mutation("conversation.archive", { id: item.id }, operationId)
            .then(async () => {
              this.app.saveLocalStorage(key, null);
              await this.refresh();
            })
            .catch((error) => {
              if (!this.closed) new Notice(String(error));
            })
            .finally(() => {
              archive.disabled = item.status === "running";
            });
        });
      }
      if (filtered.length > this.limit)
        rows
          .createEl("button", { text: "加载更多" })
          .addEventListener("click", () => {
            this.limit += 100;
            renderRows();
          });
    };
    search.addEventListener("input", () => {
      this.search = search.value;
      this.limit = 100;
      renderRows();
    });
    renderRows();
  }
}
