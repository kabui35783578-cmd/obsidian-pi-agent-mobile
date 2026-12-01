export type TableAlign = "left" | "center" | "right" | null;

export interface StreamListItem {
  text: string;
  checked?: boolean;
  children?: StreamListBlock[];
}

export type StreamListBlock = {
  type: "list";
  ordered: boolean;
  start?: number;
  items: Array<string | StreamListItem>;
};

export type StreamBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: "code"; lang: string; code: string }
  | { type: "table"; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | StreamListBlock
  | { type: "quote"; text: string }
  | {
      type: "callout";
      calloutType: string;
      title: string;
      foldable?: "+" | "-";
      body: string;
    }
  | { type: "math"; tex: string }
  | { type: "hr" }
  | { type: "paragraph"; text: string };

export interface ParsedStreamBlock {
  block: StreamBlock;
  raw: string;
}

export interface StreamingMarkdownOptions {
  enhanceBlock?: (
    markdown: string,
    target: HTMLElement,
    block: StreamBlock,
  ) => Promise<unknown> | void;
  transform?: (markdown: string) => string;
  onReset?: () => void;
}

const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/;
const HR_RE = /^\s{0,3}(?:\*(?:\s*\*){2,}|-(?:\s*-){2,}|_(?:\s*_){2,})\s*$/;
const UL_RE = /^(\s*)([-*+])\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})([^\n]*)$/;
const MATH_FENCE_RE = /^\s{0,3}\$\$(.*)$/;
const CALLOUT_RE = /^\[!([a-zA-Z0-9_-]+)\]([+-])?(?:\s+(.*))?$/;
const TASK_ITEM_RE = /^\[([ xX])\]\s*(.*)$/;
const FOOTNOTE_RE = /\[\^[^\s\]]+\]/;
const EMBED_RE = /!\[\[[^\]]+\]\]/;

function clearElement(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

/** Split a GFM table row into trimmed cells, preserving escaped pipes and pipes inside inline code. */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !isEscaped(s, s.length - 1)) s = s.slice(0, -1);

  const cells: string[] = [];
  let start = 0;
  let codeFenceLen = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && codeFenceLen === 0) {
      i++;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < s.length && s[i + run] === "`") run++;
      if (codeFenceLen === 0) codeFenceLen = run;
      else if (run === codeFenceLen) codeFenceLen = 0;
      i += run - 1;
      continue;
    }
    if (ch === "|" && codeFenceLen === 0) {
      cells.push(s.slice(start, i).replace(/\\\|/g, "|").trim());
      start = i + 1;
    }
  }
  cells.push(s.slice(start).replace(/\\\|/g, "|").trim());
  return cells;
}

/** Parse a GFM table delimiter row (e.g. `| :--- | :---: | ---: |`). */
export function parseTableDelimiter(line: string): TableAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(
      left && right ? "center" : left ? "left" : right ? "right" : null,
    );
  }
  return alignments;
}

function matchTableHeader(
  headerLine: string,
  delimLine: string,
): { headers: string[]; alignments: TableAlign[] } | null {
  if (!headerLine.includes("|")) return null;
  const alignments = parseTableDelimiter(delimLine);
  if (!alignments) return null;
  const headers = splitTableRow(headerLine);
  if (headers.length !== alignments.length || headers.length === 0) return null;
  return { headers, alignments };
}

function normalizeTableRow(cells: string[], colCount: number): string[] {
  if (cells.length === colCount) return cells;
  if (cells.length > colCount) return cells.slice(0, colCount);
  const padded = cells.slice();
  while (padded.length < colCount) padded.push("");
  return padded;
}

function matchFence(line: string): { marker: string; lang: string } | null {
  const m = line.match(FENCE_RE);
  if (!m) return null;
  const marker = m[1];
  const info = m[2];
  if (marker[0] === "`" && info.includes("`")) return null;
  return { marker, lang: info.trim() };
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return (
    /^\s{0,3}(`+|~+)\s*$/.test(line) &&
    trimmed.length >= marker.length &&
    trimmed[0] === marker[0] &&
    trimmed === marker[0].repeat(trimmed.length)
  );
}

function isBlockStarter(line: string): boolean {
  return (
    matchFence(line) !== null ||
    MATH_FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    QUOTE_RE.test(line)
  );
}

function isTableBreakStarter(line: string): boolean {
  return (
    matchFence(line) !== null ||
    MATH_FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    QUOTE_RE.test(line)
  );
}

interface LineSpan {
  end: number;
  next: number;
  complete: boolean;
}

function nextLineEnd(text: string, pos: number, final: boolean): LineSpan | null {
  if (pos >= text.length) return null;
  const nl = text.indexOf("\n", pos);
  if (nl !== -1) return { end: nl, next: nl + 1, complete: true };
  if (!final) return null;
  return { end: text.length, next: text.length, complete: false };
}

interface RawListLine {
  kind: "item";
  indent: number;
  ordered: boolean;
  start: number;
  text: string;
}

interface RawListContinuation {
  kind: "cont";
  text: string;
}

type ListEntry = RawListLine | RawListContinuation;

function normalizeIndent(ws: string): number {
  let width = 0;
  for (const ch of ws) width += ch === "\t" ? 2 : 1;
  return width;
}

function parseListEntry(line: string): RawListLine | null {
  const ul = line.match(UL_RE);
  if (ul) {
    return {
      kind: "item",
      indent: normalizeIndent(ul[1]),
      ordered: false,
      start: 1,
      text: ul[3],
    };
  }
  const ol = line.match(OL_RE);
  if (ol) {
    return {
      kind: "item",
      indent: normalizeIndent(ol[1]),
      ordered: true,
      start: Number.parseInt(ol[2], 10) || 1,
      text: ol[3],
    };
  }
  return null;
}

function buildListTree(
  entries: RawListLine[],
  startIndex: number,
  baseIndent: number,
): { block: StreamListBlock; nextIndex: number } {
  const first = entries[startIndex];
  const ordered = first.ordered;
  const start = first.start;
  const items: Array<string | StreamListItem> = [];
  let i = startIndex;

  while (i < entries.length) {
    const entry = entries[i];
    if (entry.indent < baseIndent) break;
    if (entry.indent === baseIndent && entry.ordered !== ordered) break;
    if (entry.indent > baseIndent) {
      // Unexpected deeper indent without preceding item: clamp to current level
      i++;
      continue;
    }

    let rawText = entry.text;
    let checked: boolean | undefined;
    const taskMatch = rawText.match(TASK_ITEM_RE);
    if (taskMatch) {
      checked = taskMatch[1].toLowerCase() === "x";
      rawText = taskMatch[2];
    }

    const children: StreamListBlock[] = [];
    i++;
    while (i < entries.length && entries[i].indent > baseIndent) {
      const sub = buildListTree(entries, i, entries[i].indent);
      children.push(sub.block);
      i = sub.nextIndex;
    }

    if (checked === undefined && children.length === 0) {
      items.push(rawText);
    } else {
      const item: StreamListItem = { text: rawText };
      if (checked !== undefined) item.checked = checked;
      if (children.length > 0) item.children = children;
      items.push(item);
    }
  }

  const block: StreamListBlock =
    ordered && start !== 1
      ? { type: "list", ordered, start, items }
      : { type: "list", ordered, items };
  return { block, nextIndex: i };
}

function capitalize(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : "";
}

/**
 * Parse markdown into top-level blocks.
 * When `final === false`, only closed blocks commit and any trailing partial block stays in `tail`.
 * When `final === true`, all remaining content (including unclosed tail fences/tables/lists) commits.
 */
export function parseStreamingMarkdown(
  raw: string,
  final = false,
): { committed: ParsedStreamBlock[]; tail: string } {
  const text = raw.replace(/\r\n/g, "\n");
  const committed: ParsedStreamBlock[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    while (cursor < text.length && text[cursor] === "\n") cursor++;
    if (cursor >= text.length) break;

    const firstInfo = nextLineEnd(text, cursor, final);
    if (!firstInfo) break;

    const firstLine = text.slice(cursor, firstInfo.end);

    // 1. Fenced code block
    const fence = matchFence(firstLine);
    if (fence) {
      let scan = firstInfo.next;
      let closedAt = -1;
      let codeEnd = scan;
      while (scan < text.length) {
        const lineInfo = nextLineEnd(text, scan, final);
        if (!lineInfo) break;
        const line = text.slice(scan, lineInfo.end);
        if (isClosingFence(line, fence.marker)) {
          closedAt = lineInfo.next;
          codeEnd = scan;
          break;
        }
        scan = lineInfo.next;
      }
      if (closedAt === -1) {
        if (!final) break;
        closedAt = text.length;
        codeEnd = text.length;
      }
      const codeStart = Math.min(firstInfo.next, codeEnd);
      const code = text.slice(codeStart, codeEnd).replace(/\n$/, "");
      committed.push({
        block: { type: "code", lang: fence.lang, code },
        raw: text.slice(cursor, closedAt).trimEnd(),
      });
      cursor = closedAt;
      continue;
    }

    // 2. Display math block ($$...$$)
    const mathMatch = firstLine.match(MATH_FENCE_RE);
    if (mathMatch) {
      const trailing = mathMatch[1].trimEnd();
      if (trailing.endsWith("$$") && trailing.length >= 2) {
        const expr = trailing.slice(0, -2).trim();
        if (expr.length > 0) {
          committed.push({
            block: { type: "math", tex: expr },
            raw: text.slice(cursor, firstInfo.next).trimEnd(),
          });
          cursor = firstInfo.next;
          continue;
        }
      }
      let scan = firstInfo.next;
      let closedAt = -1;
      let mathEnd = scan;
      while (scan < text.length) {
        const lineInfo = nextLineEnd(text, scan, final);
        if (!lineInfo) break;
        const line = text.slice(scan, lineInfo.end);
        if (/^\s{0,3}\$\$\s*$/.test(line)) {
          closedAt = lineInfo.next;
          mathEnd = scan;
          break;
        }
        scan = lineInfo.next;
      }
      if (closedAt === -1) {
        if (!final) break;
        closedAt = text.length;
        mathEnd = text.length;
      }
      const innerStart = Math.min(firstInfo.next, mathEnd);
      const inner = text.slice(innerStart, mathEnd);
      const prefix = mathMatch[1].trim();
      const tex = (prefix ? prefix + "\n" + inner : inner).trim();
      committed.push({
        block: { type: "math", tex },
        raw: text.slice(cursor, closedAt).trimEnd(),
      });
      cursor = closedAt;
      continue;
    }

    // 3. Horizontal rule
    if (HR_RE.test(firstLine)) {
      committed.push({
        block: { type: "hr" },
        raw: firstLine.trimEnd(),
      });
      cursor = firstInfo.next;
      continue;
    }

    // 4. ATX heading
    const heading = firstLine.match(HEADING_RE);
    if (heading) {
      committed.push({
        block: {
          type: "heading",
          level: heading[1].length as 1 | 2 | 3 | 4 | 5 | 6,
          text: heading[2].trimEnd(),
        },
        raw: firstLine.trimEnd(),
      });
      cursor = firstInfo.next;
      continue;
    }

    // 5. GFM Table
    const secondInfo = nextLineEnd(text, firstInfo.next, final);
    if (secondInfo) {
      const secondLine = text.slice(firstInfo.next, secondInfo.end);
      const tableHeader = matchTableHeader(firstLine, secondLine);
      if (tableHeader) {
        const rows: string[][] = [];
        let scan = secondInfo.next;
        let closedAt = -1;
        while (scan < text.length) {
          const lineInfo = nextLineEnd(text, scan, final);
          if (!lineInfo) break;
          const line = text.slice(scan, lineInfo.end);
          if (!line.trim()) {
            closedAt = lineInfo.next;
            break;
          }
          if (!line.includes("|") || isTableBreakStarter(line)) {
            closedAt = scan;
            break;
          }
          rows.push(
            normalizeTableRow(splitTableRow(line), tableHeader.headers.length),
          );
          scan = lineInfo.next;
        }
        if (closedAt === -1) {
          if (!final) break;
          closedAt = text.length;
        }
        committed.push({
          block: {
            type: "table",
            headers: tableHeader.headers,
            alignments: tableHeader.alignments,
            rows,
          },
          raw: text.slice(cursor, closedAt).trimEnd(),
        });
        cursor = closedAt;
        continue;
      }
    }

    // 6. Lists (ordered, unordered, nested, task lists)
    const firstListEntry = parseListEntry(firstLine);
    if (firstListEntry) {
      const entries: ListEntry[] = [firstListEntry];
      let scan = firstInfo.next;
      let closedAt = -1;

      while (scan < text.length) {
        const lineInfo = nextLineEnd(text, scan, final);
        if (!lineInfo) break;
        const line = text.slice(scan, lineInfo.end);
        if (!line.trim()) {
          closedAt = lineInfo.next;
          break;
        }
        const parsedEntry = parseListEntry(line);
        if (parsedEntry) {
          if (
            parsedEntry.indent <= firstListEntry.indent &&
            parsedEntry.ordered !== firstListEntry.ordered
          ) {
            closedAt = scan;
            break;
          }
          entries.push(parsedEntry);
          scan = lineInfo.next;
          continue;
        }
        if (/^\s{2,}\S/.test(line) && !isBlockStarter(line.trimStart())) {
          entries.push({ kind: "cont", text: line.trim() });
          scan = lineInfo.next;
          continue;
        }
        closedAt = scan;
        break;
      }

      if (closedAt === -1) {
        if (!final) break;
        closedAt = text.length;
      }

      const compact: RawListLine[] = [];
      for (const entry of entries) {
        if (entry.kind === "item") {
          compact.push({ ...entry });
        } else if (compact.length > 0) {
          compact[compact.length - 1].text += " " + entry.text;
        }
      }

      if (compact.length > 0) {
        const { block } = buildListTree(compact, 0, compact[0].indent);
        committed.push({
          block,
          raw: text.slice(cursor, closedAt).trimEnd(),
        });
        cursor = closedAt;
        continue;
      }
    }

    // 7. Blockquotes & Obsidian Callouts
    if (QUOTE_RE.test(firstLine)) {
      const lines: string[] = [];
      let scan = cursor;
      let closedAt = -1;

      while (scan < text.length) {
        const lineInfo = nextLineEnd(text, scan, final);
        if (!lineInfo) break;
        const line = text.slice(scan, lineInfo.end);
        if (!line.trim()) {
          closedAt = lineInfo.next;
          break;
        }
        const match = line.match(QUOTE_RE);
        if (!match) {
          closedAt = scan;
          break;
        }
        lines.push(match[1]);
        scan = lineInfo.next;
      }

      if (closedAt === -1) {
        if (!final) break;
        closedAt = text.length;
      }

      if (lines.length > 0) {
        const calloutMatch = lines[0].match(CALLOUT_RE);
        const block: StreamBlock = calloutMatch
          ? {
              type: "callout",
              calloutType: calloutMatch[1].toLowerCase(),
              title: calloutMatch[3]?.trim() || capitalize(calloutMatch[1]),
              ...(calloutMatch[2]
                ? { foldable: calloutMatch[2] as "+" | "-" }
                : {}),
              body: lines.slice(1).join("\n"),
            }
          : { type: "quote", text: lines.join("\n") };
        committed.push({
          block,
          raw: text.slice(cursor, closedAt).trimEnd(),
        });
        cursor = closedAt;
        continue;
      }
    }

    // 8. Paragraph block
    const paraLines: string[] = [firstLine];
    let scan = firstInfo.next;
    let closedAt = -1;
    while (scan < text.length) {
      const lineInfo = nextLineEnd(text, scan, final);
      if (!lineInfo) break;
      const line = text.slice(scan, lineInfo.end);
      if (!line.trim()) {
        closedAt = lineInfo.next;
        break;
      }
      if (isBlockStarter(line)) {
        closedAt = scan;
        break;
      }
      const nextAfter = nextLineEnd(text, lineInfo.next, final);
      if (
        nextAfter &&
        matchTableHeader(line, text.slice(lineInfo.next, nextAfter.end))
      ) {
        closedAt = scan;
        break;
      }
      paraLines.push(line);
      scan = lineInfo.next;
    }

    if (closedAt === -1) {
      if (!final) break;
      closedAt = text.length;
    }

    committed.push({
      block: { type: "paragraph", text: paraLines.join("\n") },
      raw: text.slice(cursor, closedAt).trimEnd(),
    });
    cursor = closedAt;
  }

  return {
    committed,
    tail: text.slice(cursor),
  };
}

/** Split streaming markdown text into immutable closed top-level blocks and a mutable tail. */
export function splitStreamingMarkdown(raw: string): {
  committed: StreamBlock[];
  tail: string;
} {
  const { committed, tail } = parseStreamingMarkdown(raw, false);
  return {
    committed: committed.map((item) => item.block),
    tail,
  };
}

const ESCAPABLE_RE = /^[\\`*_{}[\]()#+\-.!~=|$/<>]/;
const WORD_CHAR_RE = /[a-zA-Z0-9_]/;
const MATH_OP_RE = /[\\^_{}=+\-*/<>()|]/;

function findClosingInlineMath(text: string, openIdx: number): number {
  if (openIdx + 1 >= text.length) return -1;
  if (text[openIdx + 1] === "$" || /\s/.test(text[openIdx + 1])) return -1;
  for (let j = openIdx + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\n") return -1;
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "$") {
      if (text[j + 1] === "$") return -1;
      if (/\s/.test(text[j - 1])) return -1;
      if (j + 1 < text.length && /[0-9]/.test(text[j + 1])) return -1;
      const inner = text.slice(openIdx + 1, j);
      if (!inner) return -1;
      if (/\s/.test(inner) && /^\d/.test(inner) && !MATH_OP_RE.test(inner)) {
        return -1;
      }
      return j;
    }
  }
  return -1;
}

/** Detect whether inline text contains at least one valid `$...$` inline math span. */
export function hasInlineMath(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) i = close + run - 1;
      else i += run - 1;
      continue;
    }
    if (ch === "$" && !isEscaped(text, i)) {
      if (text[i + 1] === "$") {
        i++;
        continue;
      }
      if (findClosingInlineMath(text, i) !== -1) return true;
    }
  }
  return false;
}

function findClosingBackticks(
  text: string,
  from: number,
  runLen: number,
): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      if (run === runLen) return i;
      i += run - 1;
    }
  }
  return -1;
}

function findClosingBracket(text: string, openIdx: number): number {
  let depth = 1;
  for (let i = openIdx + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) i = close + run - 1;
      else i += run - 1;
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseLinkDestination(
  text: string,
  openParenIdx: number,
): { url: string; endIdx: number } | null {
  if (text[openParenIdx] !== "(") return null;
  let i = openParenIdx + 1;
  while (i < text.length && text[i] === " ") i++;

  let url = "";
  if (text[i] === "<") {
    const closeAngle = text.indexOf(">", i + 1);
    if (closeAngle === -1 || text.slice(i + 1, closeAngle).includes("\n"))
      return null;
    url = text.slice(i + 1, closeAngle).trim();
    i = closeAngle + 1;
  } else {
    let parenDepth = 0;
    const start = i;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n") return null;
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth--;
      } else if (/\s/.test(ch)) {
        break;
      }
      i++;
    }
    url = text.slice(start, i);
  }

  while (i < text.length && text[i] === " ") i++;
  if (i < text.length && (text[i] === '"' || text[i] === "'")) {
    const quote = text[i];
    i++;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === "\\") i++;
      if (text[i] === "\n") return null;
      i++;
    }
    if (i >= text.length) return null;
    i++;
    while (i < text.length && text[i] === " ") i++;
  }

  if (text[i] !== ")") return null;
  if (!url) return null;
  return { url, endIdx: i };
}

function isSafeLinkUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:)/i.test(url);
}

function isSafeImageUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function findDelimClose(
  text: string,
  from: number,
  marker: string,
  wordGuard: boolean,
): number {
  const len = marker.length;
  const ch = marker[0];
  for (let i = from; i <= text.length - len; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) i = close + run - 1;
      else i += run - 1;
      continue;
    }
    if (!text.startsWith(marker, i)) continue;
    // If single marker (`*` or `_`), do not match inside a double run (`**` or `__`)
    if (len === 1 && text[i + 1] === ch) {
      while (i + 1 < text.length && text[i + 1] === ch) i++;
      continue;
    }
    // Closing delimiter cannot be preceded by whitespace
    if (i > from && /\s/.test(text[i - 1])) continue;
    // Underscore word-boundary guard
    if (
      wordGuard &&
      i + len < text.length &&
      WORD_CHAR_RE.test(text[i + len])
    ) {
      continue;
    }
    if (i === from) continue;
    return i;
  }
  return -1;
}

const MAX_INLINE_DEPTH = 8;

/** Safely populate inline markdown formatting using DOM text/element nodes only (never innerHTML). */
export function appendInlineMarkdown(
  parent: HTMLElement,
  text: string,
  depth = 0,
) {
  const doc = parent.ownerDocument;
  if (!text) return;
  if (depth >= MAX_INLINE_DEPTH) {
    parent.appendChild(doc.createTextNode(text));
    return;
  }

  let plain = "";
  const flushPlain = () => {
    if (plain) {
      parent.appendChild(doc.createTextNode(plain));
      plain = "";
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    // 1. Backslash escape
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE_RE.test(text[i + 1])) {
      plain += text[i + 1];
      i++;
      continue;
    }

    // 2. Inline code span (supports multi-backtick spans)
    if (ch === "`") {
      let run = 1;
      while (i + run < text.length && text[i + run] === "`") run++;
      const close = findClosingBackticks(text, i + run, run);
      if (close !== -1) {
        flushPlain();
        let inner = text.slice(i + run, close);
        if (
          inner.length >= 2 &&
          inner.startsWith(" ") &&
          inner.endsWith(" ") &&
          /[^ ]/.test(inner)
        ) {
          inner = inner.slice(1, -1);
        }
        const code = doc.createElement("code");
        code.textContent = inner;
        parent.appendChild(code);
        i = close + run - 1;
        continue;
      }
      plain += "`".repeat(run);
      i += run - 1;
      continue;
    }

    // 3. Inline math $...$
    if (ch === "$" && text[i + 1] !== "$") {
      const close = findClosingInlineMath(text, i);
      if (close !== -1) {
        flushPlain();
        const span = doc.createElement("span");
        span.className = "math math-inline";
        const code = doc.createElement("code");
        code.className = "pi-stream-math";
        code.textContent = text.slice(i + 1, close);
        span.appendChild(code);
        parent.appendChild(span);
        i = close;
        continue;
      }
    }

    // 4. Image ![alt](url) (do not touch Obsidian embed ![[...]])
    if (ch === "!" && text[i + 1] === "[" && text[i + 2] !== "[") {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest && isSafeImageUrl(dest.url)) {
          flushPlain();
          const img = doc.createElement("img");
          img.src = dest.url;
          img.alt = text.slice(i + 2, closeBracket);
          img.loading = "lazy";
          parent.appendChild(img);
          i = dest.endIdx;
          continue;
        }
      }
    }

    // 5. Obsidian Wikilink [[target]] or [[target|alias]] (skip ![[embed]])
    if (ch === "[" && text[i + 1] === "[" && text[i - 1] !== "!") {
      const close = text.indexOf("]]", i + 2);
      if (close !== -1) {
        const inner = text.slice(i + 2, close);
        if (inner && !inner.includes("\n") && !inner.includes("[[")) {
          flushPlain();
          const pipeIdx = inner.indexOf("|");
          const target = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
          const alias = (pipeIdx === -1 ? inner : inner.slice(pipeIdx + 1)).trim();
          const a = doc.createElement("a");
          a.className = "internal-link";
          a.setAttribute("data-href", target);
          a.textContent = alias || target;
          parent.appendChild(a);
          i = close + 1;
          continue;
        }
      }
    }

    // 6. Standard Markdown link [label](url)
    if (ch === "[" && text[i + 1] !== "[") {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const dest = parseLinkDestination(text, closeBracket + 1);
        if (dest && isSafeLinkUrl(dest.url)) {
          flushPlain();
          const a = doc.createElement("a");
          a.href = dest.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          appendInlineMarkdown(
            a,
            text.slice(i + 1, closeBracket),
            depth + 1,
          );
          parent.appendChild(a);
          i = dest.endIdx;
          continue;
        }
      }
    }

    // 7. Autolink <https://...> / <mailto:...>
    if (ch === "<") {
      const auto = text
        .slice(i)
        .match(/^<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+)>/i);
      if (auto) {
        flushPlain();
        const a = doc.createElement("a");
        a.href = auto[1];
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = auto[1];
        parent.appendChild(a);
        i += auto[0].length - 1;
        continue;
      }
    }

    // 8. Emphasis, bold, strikethrough, highlight
    if (ch === "*" || ch === "_" || ch === "~" || ch === "=") {
      const isUnderscore = ch === "_";
      const prevChar = i > 0 ? text[i - 1] : "";

      // ***...*** or ___...___
      if (
        (ch === "*" || ch === "_") &&
        text.startsWith(ch.repeat(3), i) &&
        !(isUnderscore && prevChar && WORD_CHAR_RE.test(prevChar)) &&
        i + 3 < text.length &&
        !/\s/.test(text[i + 3])
      ) {
        const close = findDelimClose(text, i + 3, ch.repeat(3), isUnderscore);
        if (close !== -1) {
          flushPlain();
          const strong = doc.createElement("strong");
          const em = doc.createElement("em");
          appendInlineMarkdown(em, text.slice(i + 3, close), depth + 1);
          strong.appendChild(em);
          parent.appendChild(strong);
          i = close + 2;
          continue;
        }
      }

      // **...**, __...__, ~~...~~, ==...==
      if (
        text.startsWith(ch.repeat(2), i) &&
        !(isUnderscore && prevChar && WORD_CHAR_RE.test(prevChar)) &&
        i + 2 < text.length &&
        !/\s/.test(text[i + 2])
      ) {
        const close = findDelimClose(text, i + 2, ch.repeat(2), isUnderscore);
        if (close !== -1) {
          flushPlain();
          const tag =
            ch === "~" ? "del" : ch === "=" ? "mark" : "strong";
          const el = doc.createElement(tag);
          appendInlineMarkdown(el, text.slice(i + 2, close), depth + 1);
          parent.appendChild(el);
          i = close + 1;
          continue;
        }
      }

      // *...* or _..._
      if (
        (ch === "*" || ch === "_") &&
        !(isUnderscore && prevChar && WORD_CHAR_RE.test(prevChar)) &&
        i + 1 < text.length &&
        !/\s/.test(text[i + 1])
      ) {
        const close = findDelimClose(text, i + 1, ch, isUnderscore);
        if (close !== -1) {
          flushPlain();
          const em = doc.createElement("em");
          appendInlineMarkdown(em, text.slice(i + 1, close), depth + 1);
          parent.appendChild(em);
          i = close;
          continue;
        }
      }
    }

    plain += ch;
  }

  flushPlain();
}

function appendMultilineInline(parent: HTMLElement, text: string) {
  const doc = parent.ownerDocument;
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    appendInlineMarkdown(parent, line);
    if (index < lines.length - 1) parent.appendChild(doc.createElement("br"));
  });
}

function renderListBlock(doc: Document, block: StreamListBlock): HTMLElement {
  const list = doc.createElement(block.ordered ? "ol" : "ul");
  if (block.ordered && block.start !== undefined && block.start !== 1) {
    list.setAttribute("start", String(block.start));
  }
  for (const item of block.items) {
    const li = doc.createElement("li");
    if (typeof item === "string") {
      appendMultilineInline(li, item);
    } else {
      if (item.checked !== undefined) {
        li.className = item.checked
          ? "task-list-item is-checked"
          : "task-list-item";
        li.setAttribute("data-task", item.checked ? "x" : " ");
        const checkbox = doc.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "task-list-item-checkbox";
        checkbox.disabled = true;
        checkbox.checked = item.checked;
        li.appendChild(checkbox);
      }
      if (item.text) appendMultilineInline(li, item.text);
      if (item.children?.length) {
        for (const child of item.children) {
          li.appendChild(renderListBlock(doc, child));
        }
      }
    }
    list.appendChild(li);
  }
  return list;
}

export function renderStreamBlock(doc: Document, block: StreamBlock): HTMLElement {
  switch (block.type) {
    case "heading": {
      const el = doc.createElement(`h${block.level}`);
      appendInlineMarkdown(el, block.text);
      return el;
    }
    case "code": {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      if (block.lang) code.className = `language-${block.lang}`;
      code.textContent = block.code;
      pre.appendChild(code);
      return pre;
    }
    case "table": {
      const table = doc.createElement("table");
      const thead = doc.createElement("thead");
      const headRow = doc.createElement("tr");
      block.headers.forEach((header, colIdx) => {
        const th = doc.createElement("th");
        const align = block.alignments[colIdx];
        if (align) th.style.textAlign = align;
        appendInlineMarkdown(th, header);
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = doc.createElement("tbody");
      for (const row of block.rows) {
        const tr = doc.createElement("tr");
        row.forEach((cell, colIdx) => {
          const td = doc.createElement("td");
          const align = block.alignments[colIdx];
          if (align) td.style.textAlign = align;
          appendInlineMarkdown(td, cell);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }
    case "list":
      return renderListBlock(doc, block);
    case "quote": {
      const quote = doc.createElement("blockquote");
      const inner = parseStreamingMarkdown(block.text, true).committed;
      for (const child of inner) {
        quote.appendChild(renderStreamBlock(doc, child.block));
      }
      return quote;
    }
    case "callout": {
      const callout = doc.createElement("div");
      callout.className = "callout";
      callout.setAttribute("data-callout", block.calloutType);
      const title = doc.createElement("div");
      title.className = "callout-title";
      const titleInner = doc.createElement("div");
      titleInner.className = "callout-title-inner";
      appendInlineMarkdown(titleInner, block.title);
      title.appendChild(titleInner);
      callout.appendChild(title);
      if (block.body.trim()) {
        const content = doc.createElement("div");
        content.className = "callout-content";
        const inner = parseStreamingMarkdown(block.body, true).committed;
        for (const child of inner) {
          content.appendChild(renderStreamBlock(doc, child.block));
        }
        callout.appendChild(content);
      }
      return callout;
    }
    case "math": {
      const div = doc.createElement("div");
      div.className = "pi-stream-math-live";
      div.textContent = block.tex;
      return div;
    }
    case "hr":
      return doc.createElement("hr");
    case "paragraph": {
      const p = doc.createElement("p");
      appendMultilineInline(p, block.text);
      return p;
    }
  }
}

/** Decide whether a committed block benefits from asynchronous native Obsidian Markdown enhancement. */
export function shouldEnhanceBlock(block: StreamBlock, raw: string): boolean {
  if (
    block.type === "math" ||
    block.type === "code" ||
    block.type === "callout"
  ) {
    return true;
  }
  return (
    hasInlineMath(raw) ||
    FOOTNOTE_RE.test(raw) ||
    EMBED_RE.test(raw)
  );
}

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur) {
    const cls = cur.className ?? "";
    if (
      typeof cls === "string" &&
      (cls.includes("pi-chat-messages") ||
        cls.includes("pi-phone-timeline") ||
        cls.includes("pi-collaboration-body"))
    ) {
      return cur;
    }
    if (cur.scrollHeight > cur.clientHeight + 4) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function selectionIntersects(doc: Document, el: HTMLElement): boolean {
  const sel = doc.defaultView?.getSelection?.();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
  if (typeof sel.containsNode === "function") {
    return sel.containsNode(el, true);
  }
  const anchor = sel.anchorNode;
  const focus = sel.focusNode;
  return Boolean(
    (anchor && el.contains(anchor)) || (focus && el.contains(focus)),
  );
}

/** Incremental streaming Markdown renderer: closed blocks append once; trailing blocks render live. */
export class StreamingMarkdownRenderer {
  private container: HTMLElement;
  private options: StreamingMarkdownOptions;
  private blocksEl: HTMLElement;
  private tailEl: HTMLElement;
  private committedCount = 0;
  private lastTail = "";
  private generation = 0;
  private disposed = false;
  private liveCodeEl?: HTMLElement;
  private liveCodeNode?: Text;
  private liveCodeHeader?: string;

  constructor(
    container: HTMLElement,
    options: StreamingMarkdownOptions = {},
  ) {
    this.container = container;
    this.options = options;
    const doc = container.ownerDocument;
    clearElement(this.container);
    this.blocksEl = doc.createElement("div");
    this.blocksEl.className = "pi-stream-blocks";
    this.tailEl = doc.createElement("div");
    this.tailEl.className = "pi-stream-tail";
    this.tailEl.hidden = true;
    this.container.appendChild(this.blocksEl);
    this.container.appendChild(this.tailEl);
  }

  get isConnected(): boolean {
    return !this.disposed && this.container.isConnected;
  }

  private resetLiveCode() {
    this.liveCodeEl = undefined;
    this.liveCodeNode = undefined;
    this.liveCodeHeader = undefined;
  }

  private async enhanceCommittedBlock(
    placeholder: HTMLElement,
    item: ParsedStreamBlock,
    generation: number,
  ) {
    const enhance = this.options.enhanceBlock;
    if (!enhance) return;
    const doc = this.container.ownerDocument;
    const staging = doc.createElement("div");
    staging.className = "pi-stream-enhanced";
    try {
      await enhance(item.raw, staging, item.block);
    } catch {
      return;
    }
    if (
      this.disposed ||
      generation !== this.generation ||
      !placeholder.isConnected ||
      !staging.childNodes.length ||
      selectionIntersects(doc, placeholder)
    ) {
      return;
    }
    const scroller = findScrollContainer(this.container);
    const pinned = scroller
      ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 100
      : false;
    placeholder.replaceWith(staging);
    if (pinned && scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  update(rawText: string) {
    if (this.disposed) return;
    const text = this.options.transform
      ? this.options.transform(rawText)
      : rawText;
    const { committed, tail } = parseStreamingMarkdown(text, false);
    const doc = this.container.ownerDocument;

    if (committed.length < this.committedCount) {
      clearElement(this.blocksEl);
      this.committedCount = 0;
      this.generation++;
      this.options.onReset?.();
    }

    for (let i = this.committedCount; i < committed.length; i++) {
      const item = committed[i];
      const el = renderStreamBlock(doc, item.block);
      this.blocksEl.appendChild(el);
      if (
        this.options.enhanceBlock &&
        shouldEnhanceBlock(item.block, item.raw)
      ) {
        void this.enhanceCommittedBlock(el, item, this.generation);
      }
    }
    this.committedCount = committed.length;

    if (tail === this.lastTail) return;
    this.lastTail = tail;

    if (!tail) {
      clearElement(this.tailEl);
      this.resetLiveCode();
      this.tailEl.hidden = true;
      return;
    }

    this.tailEl.hidden = false;

    // Fast path for active unclosed fenced code block in the tail
    const firstNl = tail.indexOf("\n");
    if (firstNl !== -1) {
      const header = tail.slice(0, firstNl);
      const fence = matchFence(header);
      if (fence) {
        const body = tail.slice(firstNl + 1);
        const hasClose = body
          .split("\n")
          .some((line) => isClosingFence(line, fence.marker));
        if (
          !hasClose &&
          this.liveCodeNode?.isConnected &&
          this.liveCodeEl?.isConnected &&
          this.liveCodeHeader === header
        ) {
          const cleanBody = body.replace(/\n$/, "");
          if (
            cleanBody.startsWith(this.liveCodeNode.data) &&
            cleanBody.length > this.liveCodeNode.length
          ) {
            this.liveCodeNode.appendData(
              cleanBody.slice(this.liveCodeNode.length),
            );
          } else if (cleanBody !== this.liveCodeNode.data) {
            this.liveCodeNode.data = cleanBody;
          }
          return;
        }
      }
    }

    clearElement(this.tailEl);
    this.resetLiveCode();

    const tailParsed = parseStreamingMarkdown(tail, true).committed;
    for (const item of tailParsed) {
      const el = renderStreamBlock(doc, item.block);
      this.tailEl.appendChild(el);
    }

    if (
      tailParsed.length === 1 &&
      tailParsed[0].block.type === "code" &&
      firstNl !== -1
    ) {
      const header = tail.slice(0, firstNl);
      const fence = matchFence(header);
      if (fence) {
        const pre = this.tailEl.firstElementChild as HTMLElement | null;
        const codeEl = pre?.firstElementChild as HTMLElement | null;
        if (pre && codeEl) {
          let node = codeEl.firstChild as Text | null;
          if (!node) {
            node = doc.createTextNode("");
            codeEl.appendChild(node);
          }
          this.liveCodeEl = pre;
          this.liveCodeNode = node;
          this.liveCodeHeader = header;
        }
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.generation++;
    this.resetLiveCode();
    this.options.onReset?.();
  }
}
