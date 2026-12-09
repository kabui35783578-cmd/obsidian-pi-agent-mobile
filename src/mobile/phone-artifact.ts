import { Component, MarkdownRenderer, Modal, Notice, parseYaml, setIcon, type App } from "obsidian";
import {
  ARTIFACT_KIND_META,
  artifactOfficePreview,
  excelCellPosition,
  excelColName,
  formatOfficeAsPlainText,
  formatArtifactBinarySize,
  EMPTY_OFFICE_SUMMARY,
  officeSummarySections,
  isOfficeArtifactKind,
  parseCanvasDraft,
  wordSectionBlocks,
  type ArtifactKind,
  type OfficeDraftImage,
} from "../shared/artifacts.ts";
import { evaluateExcelWorkbook, formatExcelEvalValue } from "../shared/excel-formula.ts";
import { allowsMobileArtifactEdit, type MobileArtifactResponse, type MobileArtifactSummary } from "../shared/mobile-artifacts.ts";
import { errorText } from "../shared/types.ts";
import { safeRemoteMarkdown } from "./artifacts.ts";

function renderSafeOfficeImage(target: HTMLElement, image: OfficeDraftImage | undefined) {
  if (!image || !/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.data)) return;
  const figure = target.createEl("figure", { cls: "pi-phone-artifact-figure" });
  figure.createEl("img", { attr: { src: image.data, alt: image.alt ?? "" } });
  if (image.alt) figure.createEl("figcaption", { cls: "pi-muted", text: image.alt });
}

export interface PhoneArtifactRequest {
  conversationId: string;
  artifactId?: string;
  version?: number;
  content?: string;
  expectedAt?: string;
  status?: "draft" | "discarded" | "cancelSave";
}
type Request = (method: string, args: PhoneArtifactRequest) => Promise<MobileArtifactResponse>;

export function phoneArtifactCard(
  target: HTMLElement, item: MobileArtifactSummary | undefined, version: number | undefined,
  open: () => void, button?: HTMLButtonElement,
) {
  const meta = item && ARTIFACT_KIND_META[item.kind];
  const revision = version === undefined ? item?.versions.at(-1) : item?.versions.find((entry) => entry.version === version);
  const state = revision?.savedPath ? "已保存" : revision?.pendingPath ? "待确认保存" :
    revision?.discarded ? "已丢弃" : revision ? "待确认" : item ? "版本已清理" : undefined;
  const format = revision?.binary && item
    ? `${item.ext.slice(1).toUpperCase()} · ${formatArtifactBinarySize(revision.binary.size)}`
    : meta?.label;
  const details = [format, revision?.version ?? version ? "第 " + (revision?.version ?? version) + " 版" : "", state].filter(Boolean);
  return updatePhoneArtifactCard(target, button, revision?.title || item?.title || "查看产物",
    meta?.icon ?? "file-text", details.join(" · "), open);
}

export function updatePhoneArtifactCard(
  target: HTMLElement, button: HTMLButtonElement | undefined,
  title: string, icon: string, details: string, open?: () => void,
) {
  const card = button ?? target.createEl("button", { cls: "pi-phone-artifact-card", attr: { type: "button" } });
  const signature = JSON.stringify([title, icon, details, Boolean(open)]);
  if (card.dataset.presentation !== signature) {
    card.empty();
    card.disabled = !open;
    card.toggleClass("is-creating", !open);
    setIcon(card.createSpan({ cls: "pi-phone-artifact-icon", attr: { "aria-hidden": "true" } }), icon);
    const text = card.createSpan({ cls: "pi-phone-artifact-label" });
    text.createEl("strong", { text: title });
    if (details) text.createEl("small", { text: details, attr: open ? {} : { role: "status" } });
    const indicator = card.createSpan({ attr: { "aria-hidden": "true" } });
    if (open) setIcon(indicator, "chevron-right");
    else indicator.addClass("pi-artifact-dot");
    card.dataset.presentation = signature;
  }
  card.onclick = open ?? null;
  return card;
}

function action(parent: HTMLElement, text: string, run: () => void, cls?: string) {
  const button = parent.createEl("button", { text, cls, attr: { type: "button" } });
  button.addEventListener("click", run);
  return button;
}

export class PhoneArtifactView extends Modal {
  private result?: MobileArtifactResponse;
  private artifactId?: string;
  private version?: number;
  private mode: "preview" | "source" | "edit" = "preview";
  private editing?: string;
  private pending = false;
  private closed = false;
  private loading = false;
  private error = "";
  private confirming = false;
  private discardEdit = false;
  private stale = false;
  private sequence = 0;
  private listRefresh?: ReturnType<typeof setTimeout>;
  private revisionCache = new Map<string, MobileArtifactResponse>();
  private scrollOffsets = new Map<string, number>();
  private preview?: Component;
  private notice?: HTMLElement;
  private footer?: HTMLElement;

  constructor(app: App, private conversationId: string, private request: Request,
    entry?: { artifactId: string; version?: number }, private afterClose?: () => void) {
    super(app);
    this.artifactId = entry?.artifactId;
    this.version = entry?.version;
    this.containerEl.addClass("pi-phone-sheet-container", "pi-phone-artifact-container");
    this.modalEl.addClass("pi-phone-modal", "pi-phone-artifact-modal");
  }

  onOpen() { void this.load(); }
  onClose() {
    this.closed = true;
    this.sequence++;
    clearTimeout(this.listRefresh);
    this.releasePreview();
    this.afterClose?.();
  }
  close() {
    if (this.pending) return;
    if (this.dirty()) {
      this.discardEdit = true;
      this.error = "还有未提交的修改。";
      this.renderFooter();
      return;
    }
    super.close();
  }
  dispose() { super.close(); }

  invalidate(artifactId: string, version?: number, at?: string) {
    if (this.closed) return;
    this.revisionCache.delete(this.cacheKey());
    for (const [key, snapshot] of this.revisionCache) {
      if (snapshot.artifacts[0]?.id === artifactId && (!at || !snapshot.revision || snapshot.revision.at < at)) {
        this.revisionCache.delete(key);
        if (key !== this.cacheKey(this.artifactId, this.version)) this.scrollOffsets.delete(key);
      }
    }
    if (this.pending) return;
    if (!this.artifactId) {
      if (this.listRefresh === undefined) this.listRefresh = setTimeout(() => {
        this.listRefresh = undefined;
        if (!this.artifactId) void this.load();
      }, 100);
      return;
    }
    if (artifactId !== this.artifactId) return;
    const revision = this.result?.revision;
    if (revision && version === revision.version && at && at <= revision.at) return;
    this.stale = true;
    this.renderFooter();
  }

  private cacheKey(artifactId?: string, version?: number) {
    return JSON.stringify([artifactId ?? "", version ?? "latest"]);
  }

  private cacheResult(key: string, result: MobileArtifactResponse) {
    this.revisionCache.delete(key);
    this.revisionCache.set(key, result);
    const oldest = this.revisionCache.keys().next().value;
    if (this.revisionCache.size > 6 && oldest !== undefined) {
      this.revisionCache.delete(oldest);
      this.scrollOffsets.delete(oldest);
    }
  }

  private dirty() { return this.editing !== undefined && this.editing !== this.result?.revision?.content; }

  private args(): PhoneArtifactRequest {
    return { conversationId: this.conversationId, artifactId: this.artifactId, version: this.version };
  }

  private select(artifactId?: string, version?: number) {
    const previousKey = this.cacheKey(this.artifactId, this.version);
    const viewport = this.contentEl.querySelector(".pi-phone-artifact-preview");
    if (viewport && this.revisionCache.has(previousKey)) this.scrollOffsets.set(previousKey, viewport.scrollTop);
    this.artifactId = artifactId;
    this.version = version;
    this.result = this.revisionCache.get(this.cacheKey(artifactId, version));
    this.editing = undefined;
    this.mode = "preview";
    this.error = "";
    this.confirming = this.stale = this.discardEdit = false;
    if (this.result) this.render();
    void this.load();
  }

  private async load() {
    const seq = ++this.sequence;
    const key = this.cacheKey(this.artifactId, this.version);
    this.loading = true;
    let redraw = !this.result;
    if (redraw) this.render();
    try {
      const result = await this.request(this.artifactId ? "artifact.open" : "artifact.list", this.args());
      if (seq !== this.sequence || this.closed) return;
      const previous = this.result;
      const revision = result.revision;
      redraw = !previous || !this.artifactId || previous.writable !== result.writable ||
        previous.revision?.version !== revision?.version || previous.revision?.at !== revision?.at ||
        previous.revision?.savedPath !== revision?.savedPath ||
        JSON.stringify(previous.artifacts[0]?.versions) !== JSON.stringify(result.artifacts[0]?.versions);
      const viewport = this.contentEl.querySelector(".pi-phone-artifact-preview");
      if (viewport && this.artifactId && this.version === revision?.version) this.scrollOffsets.set(key, viewport.scrollTop);
      this.result = result;
      this.version = revision?.version ?? this.version;
      this.cacheResult(this.cacheKey(this.artifactId, this.version), result);
      this.stale = false;
      this.error = "";
    } catch (error) {
      if (seq === this.sequence) this.error = errorText(error);
    } finally {
      if (seq === this.sequence && !this.closed) {
        this.loading = false;
        if (redraw) this.render();
        else this.renderFooter();
      }
    }
  }

  private async changeStatus(status: NonNullable<PhoneArtifactRequest["status"]>) {
    const revision = this.result?.revision;
    if (!revision || this.pending) return;
    this.pending = true;
    this.contentEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(".pi-phone-artifact-tools button, .pi-phone-artifact-tools select").forEach((el) => { el.disabled = true; });
    this.error = "";
    this.renderFooter();
    try {
      this.result = await this.request("artifact.status", { ...this.args(), status, expectedAt: revision.at });
      this.cacheResult(this.cacheKey(this.artifactId, this.version), this.result);
      if (!this.closed) this.render();
    } catch (error) {
      this.error = errorText(error);
    } finally {
      this.pending = false;
      if (!this.closed) {
        const controls = this.contentEl.querySelector(".pi-phone-artifact-tools");
        const index = controls?.querySelector("button");
        const versions = controls?.querySelector("select");
        if (index) index.disabled = false;
        if (versions) versions.disabled = false;
        this.renderFooter();
      }
    }
  }

  private async mutate(save: boolean) {
    const revision = this.result?.revision;
    if (!revision || this.pending || (!save && !allowsMobileArtifactEdit(revision))) return;
    this.pending = true;
    const input = this.contentEl.querySelector("textarea");
    if (input) input.readOnly = true;
    this.contentEl.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(".pi-phone-artifact-tools button, .pi-phone-artifact-tools select").forEach((el) => { el.disabled = true; });
    this.error = "";
    this.confirming = false;
    this.renderFooter();
    try {
      const result = await this.request(save ? "artifact.save" : "artifact.edit", {
        ...this.args(), expectedAt: revision.at,
        ...(save ? {} : { content: this.editing ?? revision.content }),
      });
      if (this.closed) return;
      this.result = result;
      this.cacheResult(this.cacheKey(this.artifactId, this.version), result);
      this.mode = "preview";
      this.editing = undefined;
      this.stale = this.discardEdit = false;
      if (save) new Notice("已保存到电脑库");
      this.render();
    } catch (error) {
      if (this.closed) return;
      this.error = errorText(error);
      // The file can already exist when the last confirmation was interrupted.
      if (save) {
        try {
          const latest = await this.request("artifact.open", this.args());
          if (!this.closed) { this.result = latest; this.render(); }
        } catch { /* keep the last loaded revision available */ }
      }
    } finally {
      this.pending = false;
      if (input) input.readOnly = false;
      if (!this.closed) {
        const controls = this.contentEl.querySelector(".pi-phone-artifact-tools");
        const index = controls?.querySelector("button");
        const versions = controls?.querySelector("select");
        if (index) index.disabled = this.mode === "edit";
        if (versions) versions.disabled = this.mode === "edit";
        this.renderFooter();
      }
    }
  }

  private releasePreview() {
    this.preview?.unload();
    this.preview = undefined;
  }

  private render() {
    this.releasePreview();
    this.contentEl.empty();
    const item = this.result?.artifacts[0];
    const revision = this.result?.revision;
    this.titleEl.setText(this.artifactId && item ? revision?.title ?? item.title : "聊天产物");
    this.notice = undefined;
    this.footer = undefined;
    if (!this.result) {
      const text = this.contentEl.createDiv({ cls: "pi-phone-artifact-empty", text: this.loading ? "正在读取产物…" : this.error });
      text.setAttribute("role", "status");
      if (!this.loading) action(this.contentEl, "重试", () => void this.load());
      return;
    }
    if (!this.artifactId) {
      const list = this.contentEl.createDiv({ cls: "pi-phone-artifact-list" });
      for (const item of this.result.artifacts.slice().reverse()) phoneArtifactCard(list, item, undefined, () => this.select(item.id));
      if (!this.result.artifacts.length) list.createDiv({ cls: "pi-phone-artifact-empty", text: "这段聊天还没有产物" });
      this.renderFooter();
      return;
    }
    if (!item) return;
    const toolbar = this.contentEl.createDiv({ cls: "pi-phone-artifact-tools" });
    const index = action(toolbar, "所有产物", () => this.select());
    index.disabled = this.pending || this.mode === "edit";
    const versions = toolbar.createEl("select", { attr: { "aria-label": "切换产物版本" } });
    if (!revision) versions.createEl("option", { text: "第 " + this.version + " 版已清理", value: "" });
    for (const version of item.versions.slice().reverse()) versions.createEl("option", {
      text: "第 " + version.version + " 版", value: String(version.version),
    });
    versions.value = revision ? String(revision.version) : "";
    versions.disabled = this.pending || this.mode === "edit";
    versions.addEventListener("change", () => this.select(item.id, Number(versions.value)));
    const viewport = this.contentEl.createDiv({ cls: "pi-phone-artifact-preview" });
    if (!revision) {
      viewport.createDiv({ cls: "pi-phone-artifact-empty", text: "这个历史版本已清理。" });
      action(viewport, "打开最新版", () => this.select(item.id));
      return;
    }
    const restoreScroll = () => { viewport.scrollTop = this.scrollOffsets.get(this.cacheKey(this.artifactId, this.version)) ?? 0; };
    if (revision.binary) {
      this.mode = "preview";
      viewport.createDiv({ cls: "pi-phone-artifact-notice",
        text: `${item.ext.slice(1).toUpperCase()} · ${formatArtifactBinarySize(revision.binary.size)} · 只读文字预览` });
      const sections = officeSummarySections(revision.content);
      if (!sections.length) viewport.createDiv({ cls: "pi-phone-artifact-empty", text: EMPTY_OFFICE_SUMMARY });
      for (const section of sections) {
        const part = viewport.createEl("section", { cls: "pi-phone-artifact-original-section" });
        if (section.heading) part.createEl("h3", { text: section.heading });
        for (const line of section.lines) part.createEl("p", { text: line });
      }
      restoreScroll();
    } else if (this.mode === "edit") {
      const textarea = viewport.createEl("textarea", { attr: { "aria-label": "编辑产物源码", spellcheck: "false" } });
      textarea.value = this.editing ?? revision.content;
      textarea.addEventListener("input", () => { this.editing = textarea.value; });
      textarea.focus();
    } else if (this.mode === "source") {
      viewport.createEl("pre").createEl("code", { text: revision.content });
      restoreScroll();
    } else {
      this.preview = new Component();
      this.preview.load();
      renderPhoneArtifact(viewport, this.app, this.preview, item.kind, revision.content, revision.title ?? item.title)
        .then(() => { if (viewport.isConnected) restoreScroll(); })
        .catch((error) => {
          if (viewport.isConnected) {
            viewport.empty();
            viewport.createDiv({ cls: "pi-phone-artifact-empty", text: "预览失败。可切到源码查看。" });
            viewport.createSpan({ cls: "pi-muted", text: errorText(error) });
          }
        });
    }
    this.notice = this.contentEl.createDiv({ cls: "pi-phone-artifact-notice", attr: { role: "status" } });
    this.footer = this.contentEl.createDiv({ cls: "pi-phone-artifact-tools pi-phone-artifact-footer" });
    this.renderFooter();
  }

  private renderFooter() {
    const revision = this.result?.revision;
    if (!revision || !this.footer || !this.notice) return;
    const folder = this.result?.folder || "库根目录";
    this.notice.setText(this.error || (this.stale ? "电脑上的产物已更新。" : this.confirming
      ? "保存位置 · " + (revision.pendingPath ?? folder)
      : revision.savedPath ? "已保存 · " + revision.savedPath
      : revision.pendingPath ? "待确认 · " + revision.pendingPath
      : revision.discarded ? "已丢弃" : ""));
    this.notice.hidden = !this.notice.textContent;
    this.footer.empty();
    const button = (text: string, run: () => void, primary = false) => {
      const el = action(this.footer!, text, run, primary ? "mod-cta" : undefined);
      el.disabled = this.pending;
      return el;
    };
    const writable = this.result?.writable && !revision.savedPath && !revision.discarded;
    if (this.discardEdit) {
      button("继续编辑", () => { this.discardEdit = false; this.error = ""; this.renderFooter(); });
      button("放弃修改并返回", () => { this.editing = undefined; this.close(); });
      return;
    }
    if (this.mode === "edit") {
      button("复制编辑", () => this.copy(this.editing ?? revision.content));
      button("取消编辑", () => { this.editing = undefined; this.mode = "preview"; this.render(); });
      button(this.pending ? "正在提交…" : "提交修改", () => void this.mutate(false), true);
      return;
    }
    if (this.confirming) {
      button("取消", () => { this.confirming = false; this.renderFooter(); });
      button("确认保存", () => void this.mutate(true), true);
      return;
    }
    if (allowsMobileArtifactEdit(revision))
      button(this.mode === "preview" ? "源码" : "预览", () => {
        this.mode = this.mode === "preview" ? "source" : "preview";
        this.render();
      });
    const itemKind = this.result?.artifacts[0]?.kind;
    const itemTitle = revision.title ?? this.result?.artifacts[0]?.title ?? "";
    button(revision.binary ? "复制预览文字" : "复制", () => this.copy(
      !revision.binary && this.mode === "preview" && itemKind && isOfficeArtifactKind(itemKind)
        ? formatOfficeAsPlainText(itemKind, revision.content, itemTitle)
        : revision.content,
    ));
    if (this.result?.canReveal && revision.savedPath) {
      button("在电脑打开", () => {
        void this.request("artifact.reveal", this.args())
          .then(() => new Notice("已在电脑的 Obsidian 中打开"))
          .catch((error) => new Notice(errorText(error)));
      });
    }
    if (this.stale) button("重新载入", () => void this.load());
    if (this.result?.writable && revision.discarded)
      button("恢复草稿", () => void this.changeStatus("draft"));
    if (writable && revision.pendingPath)
      button("解除待确认", () => void this.changeStatus("cancelSave"));
    if (writable && !revision.pendingPath && (revision.binary || this.mode === "source"))
      button("丢弃草稿", () => void this.changeStatus("discarded"));
    if (writable && !revision.pendingPath && allowsMobileArtifactEdit(revision))
      button("编辑", () => { this.mode = "edit"; this.render(); });
    if (writable) button(this.pending ? "正在保存…" : revision.pendingPath ? "重试确认" : "保存到库", () => {
      this.confirming = true;
      this.renderFooter();
    }, true);
  }

  private copy(text: string) {
    if (!navigator.clipboard) { new Notice("无法访问剪贴板"); return; }
    void navigator.clipboard.writeText(text).then(() => new Notice("已复制"), () => new Notice("无法访问剪贴板"));
  }
}

export async function renderPhoneArtifact(target: HTMLElement, app: App, component: Component, kind: ArtifactKind, content: string, title: string) {
  if (kind === "markdown") {
    const body = target.createDiv({ cls: "markdown-rendered pi-phone-artifact-markdown" });
    await MarkdownRenderer.render(app, safeRemoteMarkdown(content), body, "", component);
    return;
  }
  if (kind === "web") {
    const template = target.ownerDocument.createElement("template");
    template.innerHTML = content;
    template.content.querySelectorAll("base, meta[http-equiv], iframe, object, embed").forEach((node) => node.remove());
    const frame = target.createEl("iframe", { attr: { sandbox: "", title, referrerpolicy: "no-referrer" } });
    frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:"></head><body>' + template.innerHTML + '</body></html>';
    return;
  }
  if (kind === "svg") {
    const url = URL.createObjectURL(new Blob([content], { type: "image/svg+xml" }));
    component.register(() => URL.revokeObjectURL(url));
    target.createEl("img", { cls: "pi-phone-artifact-svg", attr: { src: url, alt: title } });
    return;
  }
  if (kind === "canvas") {
    const { nodes, edges } = parseCanvasDraft(content);
    if (!nodes.length) { target.createDiv({ text: "这张白板暂无节点" }); return; }
    const visible = nodes.slice(0, 180);
    const positions = new Map(visible.map((node) => [node.id, node]));
    const svg = target.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-label", title);
    svg.setAttribute("role", "img");
    svg.classList.add("pi-phone-artifact-canvas");
    const left = Math.min(...visible.map((n) => n.x));
    const top = Math.min(...visible.map((n) => n.y));
    const width = Math.max(...visible.map((n) => n.x + n.width)) - left;
    const height = Math.max(...visible.map((n) => n.y + n.height)) - top;
    svg.setAttribute("viewBox", [left - 20, top - 20, width + 40, height + 40].join(" "));
    const shape = (tag: string, attributes: Record<string, string | number>) => {
      const el = target.ownerDocument.createElementNS(svg.namespaceURI, tag);
      for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, String(value));
      svg.append(el);
      return el;
    };
    for (const edge of edges.slice(0, 360)) {
      const a = positions.get(edge.fromNode), b = positions.get(edge.toNode);
      if (a && b) shape("line", { x1: a.x + a.width / 2, y1: a.y + a.height / 2, x2: b.x + b.width / 2, y2: b.y + b.height / 2 });
    }
    for (const n of visible) {
      shape("rect", { x: n.x, y: n.y, width: n.width, height: n.height, rx: 7 });
      shape("text", { x: n.x + 10, y: n.y + 25, "font-size": 18 }).textContent =
        String(n.label ?? n.text ?? n.file ?? n.url ?? "").split("\n")[0].slice(0, Math.min(60, Math.floor(n.width / 14)));
    }
    target.append(svg);
    for (const n of visible.filter((node) => node.text || node.file || node.url)) {
      target.createEl("p", { text: String(n.text ?? n.file ?? n.url) });
    }
    if (nodes.length > visible.length) target.createEl("small", { text: "其余节点可在源码中查看。" });
    return;
  }
  if (kind === "base") {
    const base = parseYaml(content) as { views?: { name?: string; type?: string }[] } | undefined;
    if (Array.isArray(base?.views)) for (const view of base.views.slice(0, 30)) {
      target.createDiv({ cls: "pi-phone-artifact-base-view", text: (view?.name ?? "视图") + (view?.type ? " · " + view.type : "") });
    }
    target.createEl("p", { cls: "pi-muted", text: "此处预览视图配置。实际数据库结果在电脑 Obsidian 中查看。" });
    target.createEl("pre").setText(content);
    return;
  }
  if (kind === "word") {
    const document = artifactOfficePreview("word", content, title);
    target.createEl("h2", { text: document.title });
    if (document.subtitle) target.createEl("p", { cls: "pi-muted", text: document.subtitle });
    for (const section of document.sections) {
      if (section.heading) target.createEl("h3", { text: section.heading });
      for (const block of wordSectionBlocks(section)) {
        if (block.type === "paragraph") {
          target.createEl("p", { text: block.text });
        } else if (block.type === "bullets" || block.type === "numbered") {
          const list = target.createEl(block.type === "bullets" ? "ul" : "ol");
          for (const value of block.items) list.createEl("li", { text: value });
        } else if (block.type === "table") {
          const table = target.createDiv({ cls: "pi-phone-artifact-table" }).createEl("table");
          block.headers.forEach((value, i) => {
            const headers = i === 0 ? table.createTHead().insertRow() : table.tHead!.rows[0];
            headers.createEl("th", { text: value });
          });
          for (const values of block.rows) {
            const row = table.insertRow();
            for (const value of values) row.insertCell().setText(value);
          }
        } else if (block.type === "image") {
          renderSafeOfficeImage(target, block.image);
        }
      }
    }
    return;
  }
  if (kind === "ppt") {
    const deck = artifactOfficePreview("ppt", content, title);
    let page = 0;
    const body = target.createDiv({ cls: "pi-phone-artifact-slide" });
    const nav = target.createDiv({ cls: "pi-phone-artifact-tools" });
    const previous = action(nav, "上一页", () => { page--; draw(); });
    const counter = nav.createSpan();
    const next = action(nav, "下一页", () => { page++; draw(); });
    function draw() {
      const slide = deck.slides[page];
      body.empty();
      if (slide.kicker) body.createEl("p", { cls: "pi-muted", text: slide.kicker });
      body.createEl("h2", { text: slide.title });
      if (slide.subtitle) body.createEl("p", { text: slide.subtitle });
      renderSafeOfficeImage(body, slide.image);
      for (const p of slide.paragraphs ?? []) body.createEl("p", { text: p });
      if (slide.bullets?.length) {
        const list = body.createEl(slide.ordered ? "ol" : "ul");
        for (const bullet of slide.bullets) list.createEl("li", { text: bullet });
      }
      for (const kpi of slide.kpis ?? []) body.createEl("p", { text: kpi.label + " · " + kpi.value });
      for (const bar of slide.bars ?? []) body.createEl("p", { text: bar.label + " · " + (bar.text ?? bar.value + "%") });
      counter.setText((page + 1) + " / " + deck.slides.length);
      previous.disabled = page === 0;
      next.disabled = page === deck.slides.length - 1;
    }
    draw();
    return;
  }
  const book = artifactOfficePreview("excel", content, title);
  const evaluated = evaluateExcelWorkbook(book);
  const select = target.createEl("select", { attr: { "aria-label": "切换工作表" } });
  book.sheets.forEach((sheet, i) => select.createEl("option", { text: sheet.name, value: String(i) }));
  const jump = target.createEl("input", { attr: { placeholder: "跳到单元格，如 A1", "aria-label": "单元格地址" } });
  const nav = target.createDiv({ cls: "pi-phone-artifact-tools" });
  const prev = action(nav, "上一组", () => { startRow = Math.max(0, startRow - 24); draw(); });
  const count = nav.createSpan();
  const next = action(nav, "下一组", () => { startRow += 24; draw(); });
  const formula = target.createEl("p", { cls: "pi-phone-artifact-formula" });
  const grid = target.createDiv({ cls: "pi-phone-artifact-table" });
  let startRow = 0, startCol = 0;
  const sizes = new Map<number, { rows: number; columns: number }>();
  const go = () => {
    const cell = excelCellPosition(jump.value.trim());
    if (!cell) { formula.setText("请输入有效的单元格地址"); return; }
    startRow = cell.row;
    startCol = cell.column;
    draw();
  };
  action(nav, "跳转", go);
  jump.addEventListener("keydown", (event) => { if (event.key === "Enter") go(); });
  select.addEventListener("change", () => { startRow = startCol = 0; draw(); });
  function draw() {
    const index = Number(select.value);
    const sheet = book.sheets[index];
    const sheetEval = evaluated.get(index);
    let size = sizes.get(index);
    if (!size) {
      size = { rows: sheet.rows.length, columns: 1 };
      for (const row of sheet.rows) size.columns = Math.max(size.columns, row.length);
      for (const ref of Object.keys(sheet.formulas ?? {})) {
        const pos = excelCellPosition(ref);
        if (pos) {
          size.rows = Math.max(size.rows, pos.row + 1);
          size.columns = Math.max(size.columns, pos.column + 1);
        }
      }
      sizes.set(index, size);
    }
    const { rows, columns } = size;
    startRow = Math.min(startRow, Math.max(0, rows - 1));
    startCol = Math.min(startCol, columns - 1);
    const end = Math.min(rows, startRow + 24);
    const endCol = Math.min(columns, startCol + 24);
    count.setText((startRow + 1) + "–" + end + " / " + rows);
    prev.disabled = startRow === 0;
    next.disabled = end >= rows;
    grid.empty();
    formula.empty();
    const table = grid.createEl("table");
    const headings = table.createTHead().insertRow();
    headings.createEl("th");
    for (let col = startCol; col < endCol; col++) headings.createEl("th", { text: excelColName(col) });
    const body = table.createTBody();
    for (let row = startRow; row < end; row++) {
      const tr = body.insertRow();
      tr.createEl("th", { text: String(row + 1) });
      for (let col = startCol; col < endCol; col++) {
        const ref = excelColName(col) + (row + 1);
        const raw = sheet.rows[row]?.[col];
        const expression = sheet.formulas?.[ref];
        const evalValue = sheetEval?.get(ref);
        const display = evalValue !== undefined ? formatExcelEvalValue(evalValue) : String(raw ?? "");
        const cell = tr.insertCell();
        if (expression) action(cell, display || "公式", () => formula.setText(ref + " · =" + expression.replace(/^=/, "") + (display ? "  →  " + display : "")));
        else cell.setText(display);
      }
    }
  }
  draw();
}
