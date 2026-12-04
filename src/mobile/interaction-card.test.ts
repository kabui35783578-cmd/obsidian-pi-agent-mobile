import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import type {
  ChatInteractionReply,
  ChatInteractionRequest,
} from "../shared/chat-interaction.ts";

class MockEl {
  tagName: string;
  children: MockEl[] = [];
  classes = new Set<string>();
  attrs: Record<string, string> = {};
  textContent = "";
  value = "";
  hidden = false;
  disabled = false;
  listeners = new Map<string, Array<(event?: any) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  private addChild(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    const el = new MockEl(tag);
    if (options?.cls) {
      for (const name of options.cls.split(/\s+/).filter(Boolean)) {
        el.classes.add(name);
      }
    }
    if (options?.text !== undefined) el.textContent = options.text;
    if (options?.attr) Object.assign(el.attrs, options.attr);
    this.children.push(el);
    return el;
  }

  createDiv(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    return this.addChild("div", options);
  }
  createSpan(options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    return this.addChild("span", options);
  }
  createEl(tag: string, options?: { cls?: string; text?: string; attr?: Record<string, string> }) {
    return this.addChild(tag, options);
  }
  addClass(cls: string) {
    for (const name of cls.split(/\s+/).filter(Boolean)) this.classes.add(name);
  }
  toggleClass(cls: string, force?: boolean) {
    for (const name of cls.split(/\s+/).filter(Boolean)) {
      if (force === undefined ? !this.classes.has(name) : force) this.classes.add(name);
      else this.classes.delete(name);
    }
  }
  setText(text: string) {
    this.textContent = text;
  }
  focus() {}
  addEventListener(type: string, handler: (event?: any) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }
  dispatch(type: string, event: any = {}) {
    for (const handler of this.listeners.get(type) ?? []) {
      handler({ preventDefault() {}, ...event });
    }
  }
  click() {
    if (this.disabled) return;
    this.dispatch("click");
  }
  querySelectorAll(selector: string): MockEl[] {
    const tags = selector.split(",").map((s) => s.trim().toLowerCase());
    const result: MockEl[] = [];
    const walk = (node: MockEl) => {
      for (const child of node.children) {
        if (tags.includes(child.tagName)) result.push(child);
        walk(child);
      }
    };
    walk(this);
    return result;
  }
  findByClass(cls: string): MockEl[] {
    const result: MockEl[] = [];
    const walk = (node: MockEl) => {
      for (const child of node.children) {
        if (child.classes.has(cls)) result.push(child);
        walk(child);
      }
    };
    walk(this);
    return result;
  }
}

async function loadMobileModules() {
  const output = await build({
    stdin: {
      contents: [
        'export { renderInteractionCard } from "./src/plugin/interaction-card.ts";',
        'export { toolLabel } from "./src/plugin/ui-elements.ts";',
      ].join("\n"),
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: "browser",
    format: "cjs",
    write: false,
    external: ["obsidian"],
  });
  const mod = { exports: {} as any };
  const obsidianMock = {
    App: class {},
    TFile: class {},
    setIcon(el: MockEl, name: string) {
      el.attrs["data-icon"] = name;
    },
    setTooltip() {},
  };
  runInNewContext(output.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    require(name: string) {
      assert.equal(name, "obsidian");
      return obsidianMock;
    },
  });
  return mod.exports as {
    renderInteractionCard: (
      container: any,
      request: ChatInteractionRequest,
      onResolve: (reply: ChatInteractionReply) => void,
    ) => MockEl;
    toolLabel: (name: string) => string;
  };
}

test("mobile toolLabel maps ask_user, propose_plan, and request_permission to Chinese labels", async () => {
  const { toolLabel } = await loadMobileModules();
  assert.equal(toolLabel("ask_user"), "向你确认细节");
  assert.equal(toolLabel("ask_note_task_user"), "询问待办细节");
  assert.equal(toolLabel("propose_plan"), "提交执行计划");
  assert.equal(toolLabel("request_permission"), "申请操作权限");
});

test("renderInteractionCard handles ask option click, free text, and single-submit guard", async () => {
  const { renderInteractionCard } = await loadMobileModules();

  const optionReplies: ChatInteractionReply[] = [];
  const root1 = new MockEl("div");
  const askReq: ChatInteractionRequest = {
    id: "ask-1",
    conversationId: "conv-1",
    agentId: "agent-1",
    taskId: "task-1",
    kind: "ask",
    title: "确认周报范围",
    question: "要把第 45 周也一并整理吗？",
    options: [
      { id: "opt-all", label: "全部整理", description: "包含 45 与 46 周" },
      { id: "opt-latest", label: "只看本周" },
    ],
    allowFreeText: true,
  };
  const card1 = renderInteractionCard(root1, askReq, (r) => optionReplies.push(r));
  const options = card1.findByClass("pi-interaction-option");
  assert.equal(options.length, 2);
  assert.equal(options[0].findByClass("pi-interaction-option-index")[0]?.textContent, "1");
  assert.equal(options[0].findByClass("pi-interaction-option-arrow")[0]?.attrs["data-icon"], "chevron-right");
  options[0].click();
  options[1].click();
  assert.deepEqual(JSON.parse(JSON.stringify(optionReplies)), [
    { kind: "ask", answer: "全部整理", selectedOptionId: "opt-all" },
  ]);
  assert.equal(card1.classes.has("is-submitted"), true);
  assert.equal(options[1].disabled, true);

  const textReplies: ChatInteractionReply[] = [];
  const root2 = new MockEl("div");
  const card2 = renderInteractionCard(root2, askReq, (r) => textReplies.push(r));
  const input = card2.findByClass("pi-interaction-input")[0];
  const sendBtn = card2.findByClass("pi-interaction-send")[0];
  assert.equal(sendBtn.classes.has("is-empty"), true);
  sendBtn.click();
  assert.equal(textReplies.length, 0);
  input.value = "  只整理 45 周的重点  ";
  input.dispatch("input");
  assert.equal(sendBtn.classes.has("is-empty"), false);
  sendBtn.click();
  assert.deepEqual(JSON.parse(JSON.stringify(textReplies)), [
    { kind: "ask", answer: "只整理 45 周的重点" },
  ]);
});

test("renderInteractionCard handles plan approve/revise/cancel and approval decisions", async () => {
  const { renderInteractionCard } = await loadMobileModules();

  const planReq: ChatInteractionRequest = {
    id: "plan-1",
    conversationId: "conv-1",
    agentId: "agent-1",
    taskId: "task-1",
    kind: "plan",
    title: "重构周报目录",
    summary: "按月份归档旧周报",
    steps: ["读取旧周报", "移动到归档目录"],
    files: ["2026-W45.md", "2026-W46.md"],
    risks: ["将修改目录结构"],
  };

  const approveReplies: ChatInteractionReply[] = [];
  const planCard1 = renderInteractionCard(new MockEl("div"), planReq, (r) => approveReplies.push(r));
  planCard1.findByClass("pi-interaction-actions")[0].querySelectorAll("button")[0].click();
  assert.deepEqual(JSON.parse(JSON.stringify(approveReplies)), [{ kind: "plan", decision: "approve" }]);

  const reviseReplies: ChatInteractionReply[] = [];
  const planCard2 = renderInteractionCard(new MockEl("div"), planReq, (r) => reviseReplies.push(r));
  const reviseRow = planCard2.findByClass("pi-interaction-reply")[0];
  assert.equal(reviseRow.hidden, true);
  planCard2.findByClass("pi-interaction-actions")[0].querySelectorAll("button")[1].click();
  assert.equal(reviseRow.hidden, false);
  const reviseInput = reviseRow.findByClass("pi-interaction-input")[0];
  reviseInput.value = "保留最近两周";
  reviseRow.querySelectorAll("button")[0].click();
  assert.deepEqual(JSON.parse(JSON.stringify(reviseReplies)), [
    { kind: "plan", decision: "revise", note: "保留最近两周" },
  ]);

  const cancelReplies: ChatInteractionReply[] = [];
  const planCard3 = renderInteractionCard(new MockEl("div"), planReq, (r) => cancelReplies.push(r));
  planCard3.findByClass("pi-interaction-actions")[0].querySelectorAll("button")[2].click();
  assert.deepEqual(JSON.parse(JSON.stringify(cancelReplies)), [{ kind: "plan", decision: "cancel" }]);

  const approvalReplies: ChatInteractionReply[] = [];
  const approvalCard = renderInteractionCard(
    new MockEl("div"),
    {
      id: "app-1",
      conversationId: "conv-1",
      agentId: "agent-1",
      taskId: "task-1",
      kind: "approval",
      category: "delete",
      toolName: "vault_trash",
      title: "移入回收站",
      detail: "old.md",
      reversible: true,
      canAutoApprove: true,
      canSessionAllow: true,
    },
    (r) => approvalReplies.push(r),
  );
  approvalCard.findByClass("pi-interaction-actions")[0].querySelectorAll("button")[1].click();
  assert.deepEqual(JSON.parse(JSON.stringify(approvalReplies)), [
    { kind: "approval", decision: "allow_session" },
  ]);
});
