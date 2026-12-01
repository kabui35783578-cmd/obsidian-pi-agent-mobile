import test from "node:test";
import assert from "node:assert/strict";
import {
  appendInlineMarkdown,
  hasInlineMath,
  parseStreamingMarkdown,
  renderStreamBlock,
  shouldEnhanceBlock,
  splitStreamingMarkdown,
  splitTableRow,
  StreamingMarkdownRenderer,
} from "../plugin/chat/stream-markdown.ts";

// Minimal DOM implementation for Node 22 --experimental-strip-types unit tests (no parameter properties).
class FakeText {
  nodeType = 3;
  parentElement: FakeElement | null = null;
  data: string;
  constructor(data: string) {
    this.data = data;
  }
  get isConnected(): boolean {
    return Boolean(this.parentElement?.isConnected);
  }
  get length() {
    return this.data.length;
  }
  get textContent() {
    return this.data;
  }
  set textContent(v: string) {
    this.data = v;
  }
  appendData(s: string) {
    this.data += s;
  }
  remove() {
    this.parentElement?.removeChild(this);
  }
}

class FakeElement {
  nodeType = 1;
  ownerDocument: FakeDocument;
  tagName: string;
  parentElement: FakeElement | null = null;
  childNodes: Array<FakeElement | FakeText> = [];
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  hidden = false;
  type = "";
  disabled = false;
  checked = false;
  href = "";
  target = "";
  rel = "";
  src = "";
  alt = "";
  loading = "";
  scrollHeight = 0;
  scrollTop = 0;
  clientHeight = 0;
  private _isConnected = true;

  constructor(ownerDocument: FakeDocument, tagName: string) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName;
  }

  get isConnected(): boolean {
    if (!this._isConnected) return false;
    let cur: FakeElement | null = this;
    while (cur.parentElement) cur = cur.parentElement;
    return cur === this.ownerDocument.body || cur.tagName === "ROOT";
  }

  get className() {
    return this.attrs.get("class") ?? "";
  }
  set className(v: string) {
    this.attrs.set("class", v);
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get firstElementChild(): FakeElement | null {
    return (
      (this.childNodes.find((c) => c instanceof FakeElement) as FakeElement) ??
      null
    );
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v) this.appendChild(this.ownerDocument.createTextNode(v));
  }

  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null;
  }

  appendChild<T extends FakeElement | FakeText>(child: T): T {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends FakeElement | FakeText>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }

  replaceWith(next: FakeElement) {
    const parent = this.parentElement;
    if (!parent) return;
    const idx = parent.childNodes.indexOf(this);
    if (idx === -1) return;
    if (next.parentElement) next.parentElement.removeChild(next);
    next.parentElement = parent;
    this.parentElement = null;
    parent.childNodes.splice(idx, 1, next);
  }

  remove() {
    this.parentElement?.removeChild(this);
  }

  contains(node: FakeElement | FakeText | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    for (const child of this.childNodes) {
      if (child === node) return true;
      if (child instanceof FakeElement && child.contains(node)) return true;
    }
    return false;
  }

  toHTML(): string {
    if (this.hidden) return "";
    const tag = this.tagName.toLowerCase();
    const parts: string[] = [];
    const cls = this.className;
    if (cls) parts.push(`class="${cls}"`);
    if (this.href) parts.push(`href="${this.href}"`);
    if (this.target) parts.push(`target="${this.target}"`);
    if (this.rel) parts.push(`rel="${this.rel}"`);
    if (this.src) parts.push(`src="${this.src}"`);
    if (this.alt) parts.push(`alt="${this.alt}"`);
    if (this.loading) parts.push(`loading="${this.loading}"`);
    if (this.type) parts.push(`type="${this.type}"`);
    if (this.checked) parts.push("checked");
    if (this.style.textAlign) parts.push(`align="${this.style.textAlign}"`);
    for (const [k, v] of this.attrs) {
      if (k !== "class") parts.push(`${k}="${v}"`);
    }
    const attrStr = parts.length ? " " + parts.join(" ") : "";
    if (tag === "hr" || tag === "br" || tag === "img" || tag === "input") {
      return `<${tag}${attrStr}>`;
    }
    const inner = this.childNodes
      .map((c) => (c instanceof FakeElement ? c.toHTML() : c.data))
      .join("");
    return `<${tag}${attrStr}>${inner}</${tag}>`;
  }
}

class FakeDocument {
  body: FakeElement;
  defaultView: {
    getSelection?: () => {
      isCollapsed: boolean;
      rangeCount: number;
      anchorNode: FakeElement | FakeText | null;
      focusNode: FakeElement | FakeText | null;
      containsNode?: (node: unknown, partial: boolean) => boolean;
    } | null;
  } = {};

  constructor() {
    this.body = new FakeElement(this, "ROOT");
  }
  createElement(tag: string) {
    return new FakeElement(this, tag);
  }
  createTextNode(text: string) {
    return new FakeText(text);
  }
}

test("splitTableRow handles pipes, escaped pipes, and pipes inside inline code", () => {
  assert.deepEqual(splitTableRow("| 指标 | 河南 | 安徽 |"), [
    "指标",
    "河南",
    "安徽",
  ]);
  assert.deepEqual(splitTableRow("A | B | C"), ["A", "B", "C"]);
  assert.deepEqual(splitTableRow("| `a | b` | c \\| d | ``x | y`` |"), [
    "`a | b`",
    "c | d",
    "``x | y``",
  ]);
});

test("GFM tables parse alignment, escaped pipes, no blank lines, and live tail rows", () => {
  const partialTable = [
    "| 指标 | 河南 | 安徽 |",
    "| :--- | :---: | ---: |",
    "| GDP | 6.66 万亿 | 5.30 万亿 |",
    "| 增速 | 5.6%",
  ].join("\n");

  const inc = splitStreamingMarkdown(partialTable);
  assert.equal(inc.committed.length, 0);
  assert.equal(inc.tail, partialTable);

  const liveTail = parseStreamingMarkdown(inc.tail, true);
  assert.equal(liveTail.committed.length, 1);
  assert.deepEqual(liveTail.committed[0].block, {
    type: "table",
    headers: ["指标", "河南", "安徽"],
    alignments: ["left", "center", "right"],
    rows: [
      ["GDP", "6.66 万亿", "5.30 万亿"],
      ["增速", "5.6%", ""],
    ],
  });

  const compact = [
    "对比如下：",
    "Col A | Col B",
    "--- | ---",
    "1 | 2",
    "# 总结",
    "",
  ].join("\n");
  const compactRes = splitStreamingMarkdown(compact);
  assert.deepEqual(compactRes.committed, [
    { type: "paragraph", text: "对比如下：" },
    {
      type: "table",
      headers: ["Col A", "Col B"],
      alignments: [null, null],
      rows: [["1", "2"]],
    },
    { type: "heading", level: 1, text: "总结" },
  ]);
  assert.equal(compactRes.tail, "");

  const notTable = ["标题行", "---", ""].join("\n");
  const notTableRes = splitStreamingMarkdown(notTable);
  assert.deepEqual(notTableRes.committed, [
    { type: "paragraph", text: "标题行" },
    { type: "hr" },
  ]);
});

test("Lists support ordered start, task checkboxes, nesting, continuations, and non-blank termination", () => {
  const md = [
    "3. 第一项",
    "   续行内容",
    "   - [ ] 子任务未完成",
    "   - [x] 子任务已完成",
    "4. 第二项",
    "# 下一个标题",
    "",
  ].join("\n");
  const res = splitStreamingMarkdown(md);
  assert.deepEqual(res.committed, [
    {
      type: "list",
      ordered: true,
      start: 3,
      items: [
        {
          text: "第一项 续行内容",
          children: [
            {
              type: "list",
              ordered: false,
              items: [
                { text: "子任务未完成", checked: false },
                { text: "子任务已完成", checked: true },
              ],
            },
          ],
        },
        "第二项",
      ],
    },
    { type: "heading", level: 1, text: "下一个标题" },
  ]);
});

test("Blockquotes and Obsidian callouts support nested blocks and non-blank termination", () => {
  const md = [
    "> [!warning]+ 注意事项",
    "> - 第一条",
    "> - 第二条",
    ">",
    "> | A | B |",
    "> |---|---|",
    "> | 1 | 2 |",
    "正文继续",
    "",
    "",
  ].join("\n");

  const res = splitStreamingMarkdown(md);
  assert.equal(res.committed.length, 2);
  assert.deepEqual(res.committed[0], {
    type: "callout",
    calloutType: "warning",
    title: "注意事项",
    foldable: "+",
    body: "- 第一条\n- 第二条\n\n| A | B |\n|---|---|\n| 1 | 2 |",
  });
  assert.deepEqual(res.committed[1], {
    type: "paragraph",
    text: "正文继续",
  });

  const doc = new FakeDocument();
  const el = renderStreamBlock(
    doc as unknown as Document,
    res.committed[0],
  ) as unknown as FakeElement;
  const html = el.toHTML();
  assert.ok(html.includes('data-callout="warning"'));
  assert.ok(html.includes("<ul><li>第一条</li><li>第二条</li></ul>"));
  assert.ok(html.includes("<table><thead><tr><th>A</th><th>B</th></tr></thead>"));
});

test("Display math and inline math distinguish LaTeX from currency", () => {
  const md = [
    "$$E = mc^2$$",
    "",
    "$$",
    "\\int_0^1 x^2 dx = \\frac{1}{3}",
    "$$",
    "",
    "预算在 $100 到 $200 之间，方程为 $a^2 + b^2 = c^2$。",
    "",
    "",
  ].join("\n");
  const res = splitStreamingMarkdown(md);
  assert.deepEqual(res.committed, [
    { type: "math", tex: "E = mc^2" },
    { type: "math", tex: "\\int_0^1 x^2 dx = \\frac{1}{3}" },
    {
      type: "paragraph",
      text: "预算在 $100 到 $200 之间，方程为 $a^2 + b^2 = c^2$。",
    },
  ]);

  assert.equal(hasInlineMath("花费 $100 到 $200"), false);
  assert.equal(hasInlineMath("价格 $100-$200"), false);
  assert.equal(hasInlineMath("方程 $x + y = 1$ 成立"), true);

  const doc = new FakeDocument();
  const p = doc.createElement("p");
  appendInlineMarkdown(
    p as unknown as HTMLElement,
    "花费 $100 到 $200，公式 $x + y = 1$",
  );
  assert.equal(
    p.toHTML(),
    '<p>花费 $100 到 $200，公式 <span class="math math-inline"><code class="pi-stream-math">x + y = 1</code></span></p>',
  );
});

test("Recursive inline parser handles nesting, CJK bold, snake_case guard, wikilinks, escapes, and XSS", () => {
  const doc = new FakeDocument();
  const renderInline = (input: string) => {
    const el = doc.createElement("p");
    appendInlineMarkdown(el as unknown as HTMLElement, input);
    return el.toHTML();
  };

  assert.equal(
    renderInline("这是**重点（含括号）**，继续"),
    "<p>这是<strong>重点（含括号）</strong>，继续</p>",
  );
  assert.equal(
    renderInline("变量 snake_case_var 和 foo__bar 不变，_斜体_ 生效"),
    "<p>变量 snake_case_var 和 foo__bar 不变，<em>斜体</em> 生效</p>",
  );
  assert.equal(
    renderInline("**bold `code` *em* [link](https://example.com/a_(b))**"),
    '<p><strong>bold <code>code</code> <em>em</em> <a href="https://example.com/a_(b)" target="_blank" rel="noopener noreferrer">link</a></strong></p>',
  );
  assert.equal(
    renderInline("***bi*** ~~del~~ ==mark== <https://a.test>"),
    '<p><strong><em>bi</em></strong> <del>del</del> <mark>mark</mark> <a href="https://a.test" target="_blank" rel="noopener noreferrer">https://a.test</a></p>',
  );
  assert.equal(
    renderInline("查看 [[笔记A|别名]] 与 \\*转义\\* 和 ``a ` b``"),
    '<p>查看 <a class="internal-link" data-href="笔记A">别名</a> 与 *转义* 和 <code>a ` b</code></p>',
  );
  assert.equal(
    renderInline("[bad](javascript:alert(1)) ![pic](https://example.com/a.png)"),
    '<p>[bad](javascript:alert(1)) <img src="https://example.com/a.png" alt="pic" loading="lazy"></p>',
  );
});

test("shouldEnhanceBlock routes rich blocks to native Obsidian enhancement and skips plain blocks", () => {
  assert.equal(
    shouldEnhanceBlock({ type: "code", lang: "ts", code: "x" }, "```ts\nx\n```"),
    true,
  );
  assert.equal(
    shouldEnhanceBlock({ type: "math", tex: "x^2" }, "$$\nx^2\n$$"),
    true,
  );
  assert.equal(
    shouldEnhanceBlock(
      { type: "callout", calloutType: "note", title: "Note", body: "hi" },
      "> [!note]\n> hi",
    ),
    true,
  );
  assert.equal(
    shouldEnhanceBlock(
      { type: "paragraph", text: "看 $a+b=c$" },
      "看 $a+b=c$",
    ),
    true,
  );
  assert.equal(
    shouldEnhanceBlock(
      { type: "paragraph", text: "引用[^1]和![[图.png]]" },
      "引用[^1]和![[图.png]]",
    ),
    true,
  );
  assert.equal(
    shouldEnhanceBlock(
      { type: "table", headers: ["A"], alignments: [null], rows: [["1"]] },
      "| A |\n|---|\n| 1 |",
    ),
    false,
  );
  assert.equal(
    shouldEnhanceBlock(
      { type: "paragraph", text: "花费 $100 到 $200" },
      "花费 $100 到 $200",
    ),
    false,
  );
});

test("StreamingMarkdownRenderer renders live tables/code in tail, preserves committed DOM, and double-buffers enhancement", async () => {
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const enhancedCalls: string[] = [];
  let resets = 0;
  const renderer = new StreamingMarkdownRenderer(
    container as unknown as HTMLElement,
    {
      transform: (s) => s.replace(/!\[\[([^\]]+)\]\]/g, "[[$1]]"),
      enhanceBlock: async (md, target) => {
        enhancedCalls.push(md);
        const div = doc.createElement("div");
        div.className = "enhanced-code";
        div.textContent = "ENHANCED:" + md;
        target.appendChild(div as unknown as Node);
      },
      onReset: () => {
        resets++;
      },
    },
  );

  renderer.update("| 指标 | 值 |\n|---|---|\n| GDP | 100");
  const tailEl = container.childNodes[1] as FakeElement;
  assert.equal(tailEl.hidden, false);
  assert.ok(
    tailEl.toHTML().includes("<table><thead><tr><th>指标</th><th>值</th></tr></thead><tbody><tr><td>GDP</td><td>100</td></tr></tbody></table>"),
  );

  renderer.update("| 指标 | 值 |\n|---|---|\n| GDP | 100 |\n\n```ts\nconst a = 1;");
  const blocksEl = container.childNodes[0] as FakeElement;
  assert.equal(blocksEl.childNodes.length, 1);
  assert.equal((blocksEl.firstChild as FakeElement).tagName.toLowerCase(), "table");
  const codePre = tailEl.firstChild as FakeElement;
  const codeNode = (codePre.firstChild as FakeElement).firstChild as FakeText;
  assert.equal(codeNode.data, "const a = 1;");

  renderer.update("| 指标 | 值 |\n|---|---|\n| GDP | 100 |\n\n```ts\nconst a = 1;\nconst b = 2;");
  assert.equal(tailEl.firstChild, codePre);
  assert.equal(codeNode.data, "const a = 1;\nconst b = 2;");

  renderer.update("| 指标 | 值 |\n|---|---|\n| GDP | 100 |\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n结尾![[a.png]]");
  assert.equal(blocksEl.childNodes.length, 2);
  assert.equal(
    tailEl.toHTML(),
    '<div class="pi-stream-tail"><p>结尾<a class="internal-link" data-href="a.png">a.png</a></p></div>',
  );

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(enhancedCalls.length, 1);
  assert.ok(blocksEl.toHTML().includes('class="pi-stream-enhanced"'));
  assert.ok(blocksEl.toHTML().includes("ENHANCED:"));

  renderer.update("新内容");
  assert.equal(resets, 1);
  assert.equal(blocksEl.childNodes.length, 0);
  renderer.dispose();
  assert.equal(resets, 2);
  assert.equal(renderer.isConnected, false);
});

test("StreamingMarkdownRenderer skips async enhancement swap when user has active selection inside placeholder", async () => {
  const doc = new FakeDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  let resolveEnhance!: () => void;
  const renderer = new StreamingMarkdownRenderer(
    container as unknown as HTMLElement,
    {
      enhanceBlock: async (_md, target) => {
        await new Promise<void>((r) => {
          resolveEnhance = r;
        });
        const div = doc.createElement("div");
        div.textContent = "REPLACED";
        target.appendChild(div as unknown as Node);
      },
    },
  );

  renderer.update("```js\nconsole.log(1);\n```\n");
  const blocksEl = container.childNodes[0] as FakeElement;
  const pre = blocksEl.firstChild as FakeElement;

  doc.defaultView.getSelection = () => ({
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: pre.firstChild,
    focusNode: pre.firstChild,
    containsNode: (node: unknown) => node === pre,
  });

  resolveEnhance();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(blocksEl.firstChild, pre);
  assert.ok(!blocksEl.toHTML().includes("REPLACED"));
});
