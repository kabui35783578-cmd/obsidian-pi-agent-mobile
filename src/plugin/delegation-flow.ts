import { Component, setIcon, type App } from "obsidian";
import {
  errorText,
  type AgentRecord,
  type Conversation,
  type DelegationRecord,
} from "../shared/types.ts";
import { toolLabel } from "./ui-elements.ts";
import {
  delegationFoldedLabel,
  delegationModalMessageKind,
  isSelfExecutionDelegation,
} from "../shared/delegation.ts";
import { StreamingMarkdownRenderer } from "./chat/stream-markdown.ts";

export type CollaborationPage = Conversation & {
  messageOffset?: number;
  totalMessages?: number;
};
export interface CollaborationServices {
  app: App;
  viewerAgentId?: string;
  agents(): AgentRecord[];
  avatar(parent: HTMLElement, agent: AgentRecord): void;
  load(id: string, before?: number): Promise<CollaborationPage>;
  subscribe(listener: (event: any) => void): () => void;
  render(
    text: string,
    parent: HTMLElement,
    owner: Component,
    agent?: AgentRecord,
  ): Promise<unknown>;
}
const active = (record: DelegationRecord) =>
  ["queued", "running"].includes(record.status);
const stateText = (record: DelegationRecord) =>
  record.status === "queued"
    ? "排队中"
    : record.status === "running"
      ? [record.stage, record.progress && toolLabel(record.progress) + "…"]
        .filter(Boolean).join(" · ") || "正在处理…"
      : record.status === "failed"
        ? "未完成"
        : record.status === "cancelled"
          ? "已停止"
          : record.outcome?.verification === "needs-review"
            ? "有操作未通过核验"
            : "";

/** A running exchange becomes a single receipt after it finishes. */
export class DelegationFlow {
  readonly el: HTMLElement;
  private live: HTMLElement;
  private folded: HTMLButtonElement;
  private status: HTMLElement;
  private problem: HTMLElement;
  private incoming: HTMLElement;
  private reply: HTMLElement;
  private count: HTMLElement;
  private foldedPeer: HTMLElement;
  private streamRenderer?: StreamingMarkdownRenderer;
  private streamComponent?: Component;
  private hasStreamText = false;
  private life: Component;
  private modal?: DelegationChatModal;
  private disposed = false;
  constructor(
    parent: HTMLElement,
    private owner: Component,
    private services: CollaborationServices,
    private record: DelegationRecord,
  ) {
    this.life = owner.addChild(new Component());
    const selfExecution = isSelfExecutionDelegation(record);
    this.el = parent.createDiv({ cls: "pi-delegation pi-collaboration-flow" });
    this.el.dataset.conversationId = record.conversationId;
    this.live = this.el.createDiv({ cls: "pi-collaboration-live" });
    const sent = this.live.createDiv({ cls: "pi-collaboration-receipt" });
    if (selfExecution) {
      const btn = sent.createEl("button", {
        cls: "pi-collaboration-name",
        text: "后台执行",
        attr: { type: "button", "aria-expanded": "false" },
      });
      this.life.registerDomEvent(btn, "click", () => this.open());
    } else {
      sent.createSpan({
        text:
          services.viewerAgentId === record.toAgentId ? "消息来自" : "已发消息给",
      });
      this.identity(sent, this.otherAgent(record));
    }
    this.status = this.live.createDiv({
      cls: "pi-collaboration-progress",
      attr: { role: "status", "aria-live": "polite" },
    });
    this.incoming = this.live.createDiv({ cls: "pi-collaboration-incoming" });
    const source = this.incoming.createDiv({ cls: "pi-collaboration-receipt" });
    if (selfExecution) {
      const btn = source.createEl("button", {
        cls: "pi-collaboration-name",
        text: "执行输出",
        attr: { type: "button", "aria-expanded": "false" },
      });
      this.life.registerDomEvent(btn, "click", () => this.open());
    } else {
      source.createSpan({ text: "消息来自" });
      this.identity(source, this.otherAgent(record));
    }
    this.reply = this.incoming.createDiv({
      cls: "pi-collaboration-bubble markdown-rendered",
    });
    this.folded = this.el.createEl("button", {
      cls: "pi-collaboration-folded",
      attr: { type: "button", "aria-expanded": "false" },
    });
    this.count = this.folded.createSpan();
    this.foldedPeer = this.folded.createSpan({ cls: "pi-collaboration-folded-peer" });
    if (!selfExecution) {
      const target = services
        .agents()
        .find((a) => a.id === this.otherAgent(record));
      if (target) services.avatar(this.foldedPeer, target);
      this.foldedPeer.createSpan({ text: target?.name ?? "助手" });
    }
    this.life.registerDomEvent(this.folded, "click", () => this.open());
    this.problem = this.el.createDiv({
      cls: "pi-collaboration-problem",
      attr: { role: "status" },
    });
    this.life.register(() => {
      this.disposed = true;
      this.disposeStreamRenderer();
      this.modal?.close(true);
    });
    this.update(record);
  }
  private otherAgent(record: DelegationRecord) {
    return this.services.viewerAgentId === record.toAgentId
      ? record.fromAgentId
      : record.toAgentId;
  }
  private identity(parent: HTMLElement, id: string) {
    const agent = this.services.agents().find((a) => a.id === id);
    if (agent) this.services.avatar(parent, agent);
    const button = parent.createEl("button", {
      cls: "pi-collaboration-name",
      text: agent?.name ?? "助手",
      attr: { type: "button", "aria-expanded": "false" },
    });
    this.life.registerDomEvent(button, "click", () => this.open());
  }
  private open() {
    if (this.modal) {
      const wasVisible = this.modal.connected;
      this.modal.close();
      if (wasVisible) return;
    }
    this.folded.setAttribute("aria-expanded", "true");
    this.modal = new DelegationChatModal(
      this.el,
      this.services,
      this.record,
      (count) => {
        if (!this.disposed) {
          this.record = { ...this.record, messageCount: count };
          this.update(this.record);
        }
      },
      () => {
        this.modal = undefined;
        this.folded.setAttribute("aria-expanded", "false");
      },
    );
    this.modal.open();
  }
  update(record: DelegationRecord) {
    this.record = record;
    this.el.dataset.status = record.status;
    const folded = delegationFoldedLabel(record, this.services.viewerAgentId);
    this.count.setText(folded.text);
    this.foldedPeer.hidden = !folded.showPeer;
    if (record.longWork) {
      this.live.hidden = true;
      this.folded.hidden = false;
      this.problem.hidden = true;
      return;
    }
    this.live.hidden = !active(record);
    this.folded.hidden = active(record);
    this.status.setText(stateText(record));
    const problem = active(record) ? "" : record.error || stateText(record);
    this.problem.hidden = !problem;
    this.problem.setText(problem);
    this.incoming.hidden = !this.hasStreamText;
  }
  private disposeStreamRenderer() {
    this.streamRenderer?.dispose();
    this.streamRenderer = undefined;
    if (this.streamComponent) {
      this.life.removeChild(this.streamComponent);
      this.streamComponent = undefined;
    }
  }
  stream(text: string) {
    if (!active(this.record) || this.disposed) return;
    if (!text) {
      this.disposeStreamRenderer();
      this.reply.empty();
      this.hasStreamText = false;
      this.incoming.hidden = true;
      return;
    }
    this.hasStreamText = true;
    this.incoming.hidden = false;
    if (!this.streamRenderer?.isConnected) {
      this.disposeStreamRenderer();
      const sender = this.services
        .agents()
        .find((a) => a.id === this.otherAgent(this.record));
      this.streamRenderer = new StreamingMarkdownRenderer(this.reply, {
        enhanceBlock: (md, target) => {
          if (!this.streamComponent) {
            this.streamComponent = this.life.addChild(new Component());
          }
          return this.services.render(md, target, this.streamComponent, sender);
        },
        onReset: () => {
          if (this.streamComponent) {
            this.life.removeChild(this.streamComponent);
            this.streamComponent = undefined;
          }
        },
      });
    }
    this.streamRenderer.update(text);
  }
  closeDetail(immediate = false) { if (!this.modal?.connected) return false; this.modal.close(immediate); return true; }
  dispose() {
    this.owner.removeChild(this.life);
    this.el.remove();
  }
}

/** Explicit drill-in to the actual transcript, including follow-up corrections. */
export class DelegationChatModal {
  private contentEl!: HTMLElement;
  private modalEl!: HTMLElement;
  private inertSiblings = new Map<HTMLElement, boolean>();
  get connected() {
    return !!this.modalEl?.isConnected;
  }
  private life = new Component();
  private body!: HTMLElement;
  private status!: HTMLElement;
  private data?: CollaborationPage;
  private closed = false;
  private finalized = false;
  private morphAnimation?: Animation;
  private contentAnimations: Animation[] = [];
  private sourceLayers: HTMLElement[] = [];
  private morphTimer?: ReturnType<typeof setTimeout>;
  private pair?: HTMLButtonElement;
  private profile?: HTMLElement;
  private profileVisibility = "";
  private profileHidden = false;
  private revision = 0;
  private pending?: Promise<void>;
  private refreshAgain = false;
  private olderLoading = false;
  private streamRow?: HTMLElement;
  private streamRenderer?: StreamingMarkdownRenderer;
  private streamComponent?: Component;
  private streamText = "";
  private rendering?: Component;
  constructor(
    private anchor: HTMLElement,
    private services: CollaborationServices,
    private record: DelegationRecord,
    private counted: (count: number) => void,
    private finished: () => void,
  ) {}
  open() {
    const host =
      this.anchor.closest<HTMLElement>(".pi-agent-view") ?? this.anchor;
    for (const child of Array.from(host.children)) {
      if (!(child instanceof HTMLElement)) continue;
      this.inertSiblings.set(child, child.hasAttribute("inert"));
      if (child.classList.contains("pi-chat-header")) {
        for (const action of Array.from(child.children))
          if (action instanceof HTMLElement && !action.classList.contains("pi-phone-identity"))
            this.sourceLayers.push(action);
      } else this.sourceLayers.push(child);
      child.setAttribute("inert", "");
    }
    this.modalEl = host.createDiv({
      cls: "pi-collaboration-inline",
      attr: { role: "region" },
    });
    this.contentEl = this.modalEl.createDiv({ cls: "pi-collaboration-chat" });
    this.profile = host.querySelector<HTMLElement>(".pi-phone-header .pi-phone-identity") ?? undefined;
    this.onOpen();
    this.morph(true);
  }
  private stopMorph() {
    if (this.morphTimer) clearTimeout(this.morphTimer);
    this.morphTimer = undefined;
    const animation = this.morphAnimation;
    this.morphAnimation = undefined;
    animation?.cancel();
    for (const content of this.contentAnimations) content.cancel();
    this.contentAnimations = [];
    if (this.profile && this.profileHidden) this.profile.style.visibility = this.profileVisibility;
    this.profileHidden = false;
  }
  private morph(opening: boolean) {
    const win = this.modalEl.ownerDocument.defaultView;
    const pair = this.pair, profile = this.profile;
    if (!this.anchor.closest(".pi-phone-view") || !pair || !profile ||
        win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ||
        typeof pair.animate !== "function") {
      if (!opening) this.onClose();
      return;
    }
    const current = pair.getBoundingClientRect();
    const transitioning = this.modalEl.classList.contains("is-capsule-morphing");
    const destination = [this.body, this.status, this.contentEl.querySelector<HTMLElement>(".pi-collaboration-footer")]
      .filter((element): element is HTMLElement => !!element);
    const opacity = (element: HTMLElement) => Number(win?.getComputedStyle(element).opacity ?? 1);
    const sourceBefore = transitioning ? this.sourceLayers.map(opacity) : [];
    const destinationBefore = transitioning ? destination.map(opacity) : [];
    this.stopMorph();
    const full = pair.getBoundingClientRect(), single = profile.getBoundingClientRect();
    if (!full.width || !single.width) {
      if (!opening) this.onClose();
      return;
    }
    this.profileVisibility = profile.style.visibility;
    profile.style.visibility = "hidden";
    this.profileHidden = true;
    this.modalEl.classList.add("is-capsule-morphing");
    const duration = opening ? 260 : 220;
    this.contentAnimations = [
      ...this.sourceLayers.map((layer, index) => {
        const normal = opacity(layer);
        const from = transitioning ? sourceBefore[index] : opening ? normal : 0;
        const to = opening ? 0 : normal;
        return layer.animate([{ opacity: from }, { opacity: to }], { duration, easing: "ease-in-out", fill: "both" });
      }),
      ...destination.map((layer, index) => {
        const normal = opacity(layer);
        const from = transitioning ? destinationBefore[index] : opening ? 0 : normal;
        const to = opening ? normal : 0;
        return layer.animate([{ opacity: from }, { opacity: to }], { duration, easing: "ease-in-out", fill: "both" });
      }),
    ];
    const offsetX = (single.left + single.width / 2) - (full.left + full.width / 2);
    const offsetY = single.top - full.top;
    const small = { width: `${single.width}px`, transform: `translate(${offsetX}px, ${offsetY}px)` };
    const large = { width: `${full.width}px`, transform: "translate(0px, 0px)" };
    const from = opening ? small : { width: `${current.width || full.width}px`, transform: "translate(0px, 0px)" };
    const to = opening ? large : small;
    const animation = pair.animate([from, to], {
      duration,
      easing: "cubic-bezier(.2,.8,.2,1)", fill: "both",
    });
    this.morphAnimation = animation;
    const finish = () => {
      if (this.morphAnimation !== animation || this.finalized) return;
      this.stopMorph();
      if (opening) this.modalEl.classList.remove("is-capsule-morphing");
      else this.onClose();
    };
    this.morphTimer = setTimeout(finish, opening ? 340 : 300);
    void animation.finished.then(finish, () => {});
  }
  close(immediate = false) {
    if (this.finalized) return;
    if (this.closed) {
      if (immediate) this.onClose();
      return;
    }
    this.closed = true;
    ++this.revision;
    this.life.unload();
    this.modalEl.setAttribute("inert", "");
    if (immediate) this.onClose();
    else this.morph(false);
  }
  onOpen() {
    this.life.load();
    const selfExecution = isSelfExecutionDelegation(this.record);
    const header = this.contentEl.createDiv({ cls: "pi-collaboration-header" });
    const pair = header.createEl("button", {
      cls: "pi-collaboration-pair",
      attr: {
        type: "button",
        "aria-label": selfExecution ? "关闭执行记录" : "关闭消息流转",
      },
    });
    this.life.registerDomEvent(pair, "click", () => this.close());
    this.pair = pair;
    if (selfExecution) {
      pair.classList.add("is-self-execution");
      const person = pair.createSpan({ cls: "pi-collaboration-person" });
      const agent = this.services.agents().find((a) => a.id === this.record.toAgentId);
      if (agent) this.services.avatar(person, agent);
      person.createSpan({ cls: "pi-collaboration-pair-name", text: agent?.name ?? "助手" });
      pair.createSpan({ cls: "pi-collaboration-direction", text: "·" });
      pair.createSpan({ cls: "pi-collaboration-role-label", text: "执行记录" });
      this.modalEl.setAttribute("aria-label", `${agent?.name ?? "助手"}的执行记录`);
    } else {
      const desktop = !!this.anchor.closest(".pi-phone-view");
      const selfId = this.services.viewerAgentId ?? this.record.fromAgentId;
      const ids = desktop
        ? [selfId === this.record.toAgentId ? this.record.fromAgentId : this.record.toAgentId, selfId]
        : [this.record.fromAgentId, this.record.toAgentId];
      for (const [index, id] of ids.entries()) {
        const person = pair.createSpan({ cls: "pi-collaboration-person" });
        const agent = this.services.agents().find((a) => a.id === id);
        if (agent) this.services.avatar(person, agent);
        person.createSpan({ cls: "pi-collaboration-pair-name", text: agent?.name ?? "助手" });
        if (!index)
          setIcon(pair.createSpan({ cls: "pi-collaboration-direction" }), "arrow-left-right");
      }
      this.modalEl.setAttribute("aria-label", pair.textContent + "的协作对话");
    }
    this.body = this.contentEl.createDiv({
      cls: "pi-collaboration-transcript",
    });
    this.status = this.contentEl.createDiv({
      cls: "pi-collaboration-modal-status",
      attr: { role: "status", "aria-live": "polite" },
    });
    const footer = this.contentEl.createDiv({ cls: "pi-collaboration-footer" });
    this.life.registerDomEvent(
      footer.createEl("button", {
        cls: "pi-collaboration-close",
        text: selfExecution ? "关闭记录" : "关闭聊天",
        attr: { type: "button" },
      }),
      "click",
      () => this.close(),
    );
    this.life.register(
      this.services.subscribe((event) => {
        if (
          event.type === "chat.delta" &&
          event.conversationId === this.record.conversationId
        )
          this.append(event.delta ?? "");
        else if (
          event.type === "chat.streamReset" &&
          event.conversationId === this.record.conversationId
        ) {
          this.streamText = "";
          this.disposeStreamRenderer(true);
        } else if (
          (event.type === "conversation.changed" &&
            event.id === this.record.conversationId) ||
          (event.type === "delegation.updated" &&
            event.conversationId === this.record.conversationId)
        ) {
          if (event.type === "delegation.updated") this.record = event;
          void this.refresh();
        }
      }),
    );
    void this.refresh();
  }
  private checked(page: CollaborationPage) {
    if (
      page.id !== this.record.conversationId ||
      page.agentId !== this.record.toAgentId ||
      page.parent?.conversationId !== this.record.parentConversationId ||
      page.parent.agentId !== this.record.fromAgentId
    )
      throw Error("无法核对这段协作消息的来源");
    return page;
  }
  private refresh() {
    if (this.pending) {
      this.refreshAgain = true;
      return this.pending;
    }
    return (this.pending ??= (async () => {
      try {
        this.status.setText("正在读取消息…");
        const page = this.checked(
          await this.services.load(this.record.conversationId),
        );
        if (this.closed) return;
        const offset = page.messageOffset ?? 0;
        if (this.data && (this.data.messageOffset ?? 0) < offset) {
          const oldStart = this.data.messageOffset ?? 0;
          page.messages = [
            ...this.data.messages.slice(0, offset - oldStart),
            ...page.messages,
          ];
          page.messageOffset = oldStart;
        }
        this.data = page;
        if (page.status !== "running") this.streamText = "";
        this.counted(page.totalMessages ?? page.messages.length);
        await this.render();
        if (!this.closed)
          this.status.setText(
            page.status === "running"
              ? "正在处理…"
              : page.status === "cancelled"
                ? "已停止"
                : page.status === "failed"
                  ? "未完成"
                  : stateText(this.record),
          );
      } catch (error) {
        if (!this.closed) this.failure(error);
      } finally {
        this.pending = undefined;
        if (this.refreshAgain && !this.closed) {
          this.refreshAgain = false;
          void this.refresh();
        }
      }
    })());
  }
  private failure(error: unknown) {
    this.status.empty();
    this.status.createSpan({ text: "消息读取失败：" + errorText(error) });
    const retry = this.status.createEl("button", {
      text: "重试",
      cls: "pi-text-button",
    });
    this.life.registerDomEvent(retry, "click", () => void this.refresh());
  }
  private async older() {
    if (!this.data || !this.data.messageOffset || this.olderLoading) return;
    this.olderLoading = true;
    const before = this.data.messageOffset,
      revision = this.revision;
    const height = this.body.scrollHeight,
      top = this.body.scrollTop;
    try {
      const page = this.checked(
        await this.services.load(this.record.conversationId, before),
      );
      if (this.closed || revision !== this.revision) return;
      this.data = {
        ...this.data,
        messages: [...page.messages, ...this.data.messages],
        messageOffset: page.messageOffset ?? 0,
      };
      await this.render(false);
      if (!this.closed)
        this.body.scrollTop = top + this.body.scrollHeight - height;
    } catch (error) {
      if (!this.closed) this.failure(error);
    } finally {
      this.olderLoading = false;
    }
  }
  private disposeStreamRenderer(removeRow = false) {
    this.streamRenderer?.dispose();
    this.streamRenderer = undefined;
    if (this.streamComponent) {
      this.life.removeChild(this.streamComponent);
      this.streamComponent = undefined;
    }
    if (removeRow) {
      this.streamRow?.remove();
    }
    this.streamRow = undefined;
  }
  private async render(follow = true) {
    const revision = ++this.revision;
    const bottom =
      this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight <
      80;
    const top = this.body.scrollTop;
    this.disposeStreamRenderer();
    this.body.empty();
    const rendering = this.life.addChild(new Component());
    if (this.rendering) this.life.removeChild(this.rendering);
    this.rendering = rendering;
    if (this.data!.messageOffset) {
      const older = this.body.createEl("button", {
        cls: "pi-collaboration-earlier",
        text: "加载更早消息",
      });
      rendering.registerDomEvent(older, "click", () => void this.older());
    }
    const ready: Promise<unknown>[] = [];
    for (const [index, message] of this.data!.messages.entries()) {
      const previous = this.data!.messages[index - 1];
      if (
        !previous ||
        new Date(message.at).getTime() - new Date(previous.at).getTime() >
          5 * 60_000
      ) {
        const date = new Date(message.at),
          today = date.toDateString() === new Date().toDateString();
        this.body.createEl("time", {
          cls: "pi-collaboration-date",
          text:
            (today
              ? "今天"
              : date.toLocaleDateString("zh-CN", {
                  month: "numeric",
                  day: "numeric",
                })) +
            " " +
            date.toLocaleTimeString("zh-CN", {
              hour: "2-digit",
              minute: "2-digit",
            }),
        });
      }
      const kind = delegationModalMessageKind(message.role, this.record);
      const displaySender =
        kind === "from"
          ? this.services.agents().find((a) => a.id === this.record.fromAgentId)
          : kind === "to"
            ? this.services.agents().find((a) => a.id === this.record.toAgentId)
            : undefined;
      const linkAgent =
        displaySender ??
        this.services.agents().find((a) => a.id === this.record.toAgentId);
      const row = this.body.createDiv({
        cls: displaySender
          ? "pi-collaboration-message"
          : "pi-collaboration-message is-no-avatar",
      });
      const label = row.createDiv({
        cls: "pi-collaboration-sender",
        text:
          kind === "system"
            ? "系统"
            : kind === "task"
              ? "任务要求"
              : (displaySender?.name ?? "助手"),
      });
      if (displaySender) label.dataset.role = displaySender.role;
      const line = row.createDiv({ cls: "pi-collaboration-message-line" });
      if (displaySender) this.services.avatar(line, displaySender);
      const bubble = line.createDiv({
        cls: "pi-collaboration-bubble markdown-rendered",
      });
      ready.push(this.services.render(message.text, bubble, rendering, linkAgent));
    }
    if (!this.data!.messages.length)
      this.body.createDiv({
        cls: "pi-collaboration-progress",
        text: "暂无消息",
      });
    await Promise.allSettled(ready);
    if (!this.closed && revision === this.revision) {
      if (this.streamText && this.data!.status === "running") this.append("");
      this.body.scrollTop = follow && bottom ? this.body.scrollHeight : top;
    }
  }
  private append(delta: string) {
    if (this.closed || (!delta && !this.streamText)) return;
    const follow =
      this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight <
      80;
    this.streamText += delta;
    if (!this.streamRenderer?.isConnected) {
      this.disposeStreamRenderer(true);
      const row = this.body.createDiv({ cls: "pi-collaboration-message" });
      const sender = this.services
        .agents()
        .find((a) => a.id === this.record.toAgentId);
      row.createDiv({
        cls: "pi-collaboration-sender",
        text: sender?.name ?? "助手",
      });
      const line = row.createDiv({ cls: "pi-collaboration-message-line" });
      if (sender) this.services.avatar(line, sender);
      const bubble = line.createDiv({
        cls: "pi-collaboration-bubble markdown-rendered",
      });
      this.streamRow = row;
      this.streamRenderer = new StreamingMarkdownRenderer(bubble, {
        enhanceBlock: (md, target) => {
          if (!this.streamComponent) {
            this.streamComponent = this.life.addChild(new Component());
          }
          return this.services.render(md, target, this.streamComponent, sender);
        },
        onReset: () => {
          if (this.streamComponent) {
            this.life.removeChild(this.streamComponent);
            this.streamComponent = undefined;
          }
        },
      });
    }
    this.streamRenderer.update(this.streamText);
    if (follow) this.body.scrollTop = this.body.scrollHeight;
  }
  onClose() {
    if (this.finalized) return;
    this.finalized = true;
    this.closed = true;
    this.disposeStreamRenderer();
    this.stopMorph();
    for (const [child, wasInert] of this.inertSiblings)
      if (!wasInert) child.removeAttribute("inert");
    this.inertSiblings.clear();
    this.finished();
    this.modalEl.remove();
  }
}
