import { canvasPreview, parseCanvas, type CanvasData } from "./canvas-data.ts";

export type ArtifactKind =
  | "markdown"
  | "canvas"
  | "base"
  | "svg"
  | "web"
  | "word"
  | "excel"
  | "ppt";

export type ArtifactGroup = "写作" | "网页" | "办公";
export type ArtifactStatus = "generating" | "draft" | "saved" | "discarded";

export interface ArtifactRef {
  artifactId: string;
  version: number;
}

export interface ArtifactVersion {
  version: number;
  content: string;
  title?: string;
  at: string;
  messageIndex?: number;
  summary?: string;
  savedPath?: string;
  pendingPath?: string | null;
  discarded?: boolean;
}

export interface ArtifactRecord {
  id: string;
  kind: ArtifactKind;
  title: string;
  ext: string;
  status: ArtifactStatus;
  versions: ArtifactVersion[];
  savedPath?: string;
  legacySavedPath?: string;
  suggestedFolder?: string;
  stage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactStreamEvent {
  conversationId: string;
  taskId: string;
  toolCallId: string;
  artifactId?: string;
  kind: ArtifactKind;
  title: string;
  ext: string;
  content: string;
  stage?: string;
  done?: boolean;
}

export interface ArtifactViewTab {
  id: "preview" | "source";
  label: string;
  icon: "eye" | "code";
}

export interface ArtifactKindMeta {
  kind: ArtifactKind;
  label: string;
  ext: string;
  group: ArtifactGroup;
  icon: string;
  isOffice: boolean;
  views?: readonly ArtifactViewTab[];
}

export const ARTIFACT_KIND_META: Readonly<Record<ArtifactKind, ArtifactKindMeta>> = {
  markdown: {
    kind: "markdown",
    label: "Markdown",
    ext: ".md",
    group: "写作",
    icon: "file-text",
    isOffice: false,
    views: [
      { id: "preview", label: "实时预览", icon: "eye" },
      { id: "source", label: "源码", icon: "code" },
    ],
  },
  canvas: {
    kind: "canvas",
    label: "Canvas 白板",
    ext: ".canvas",
    group: "写作",
    icon: "layout-dashboard",
    isOffice: false,
    views: [
      { id: "preview", label: "白板", icon: "eye" },
      { id: "source", label: "JSON", icon: "code" },
    ],
  },
  base: {
    kind: "base",
    label: "Base 数据库",
    ext: ".base",
    group: "写作",
    icon: "table-2",
    isOffice: false,
    views: [
      { id: "preview", label: "表格", icon: "eye" },
      { id: "source", label: "YAML", icon: "code" },
    ],
  },
  svg: {
    kind: "svg",
    label: "SVG 矢量图",
    ext: ".svg",
    group: "写作",
    icon: "shapes",
    isOffice: false,
    views: [
      { id: "preview", label: "图形", icon: "eye" },
      { id: "source", label: "SVG", icon: "code" },
    ],
  },
  web: {
    kind: "web",
    label: "网页",
    ext: ".html",
    group: "网页",
    icon: "globe",
    isOffice: false,
    views: [
      { id: "preview", label: "预览", icon: "eye" },
      { id: "source", label: "代码", icon: "code" },
    ],
  },
  word: {
    kind: "word",
    label: "Word 文档",
    ext: ".docx",
    group: "办公",
    icon: "file-text",
    isOffice: true,
  },
  excel: {
    kind: "excel",
    label: "Excel 表格",
    ext: ".xlsx",
    group: "办公",
    icon: "file-spreadsheet",
    isOffice: true,
  },
  ppt: {
    kind: "ppt",
    label: "PPT 演示",
    ext: ".pptx",
    group: "办公",
    icon: "presentation",
    isOffice: true,
  },
};

export const ARTIFACT_GROUPS: readonly ArtifactGroup[] = ["写作", "网页", "办公"];
export const ARTIFACT_CONTENT_LIMIT = 512 * 1024;
export const ARTIFACT_MAX_VERSIONS = 30;

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && Object.hasOwn(ARTIFACT_KIND_META, value);
}

export function artifactByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** Sanitize user/model provided title into a safe cross-platform base filename. */
export function sanitizeArtifactTitle(raw: string): string {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.(md|canvas|base|svg|html?|docx|xlsx|pptx)$/i, "")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const limited = cleaned.slice(0, 80).trim();
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(limited)) return "_" + limited.slice(0, 79);
  return limited || "未命名草稿";
}

export function normalizeVaultFolder(folder: string): string {
  const normalized = String(folder ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
  return normalized;
}

/** Resolve a non-colliding vault-relative target path for saving an artifact. */
export function resolveArtifactSavePath(
  folder: string,
  title: string,
  ext: string,
  exists: (candidate: string) => boolean,
): string {
  const safeFolder = normalizeVaultFolder(folder);
  const safeTitle = sanitizeArtifactTitle(title);
  const safeExt = ext.startsWith(".") ? ext : `.${ext}`;
  const join = (name: string) => (safeFolder ? `${safeFolder}/${name}${safeExt}` : `${name}${safeExt}`);
  const first = join(safeTitle);
  if (!exists(first)) return first;
  for (let i = 2; i <= 999; i++) {
    const candidate = join(`${safeTitle}-${i}`);
    if (!exists(candidate)) return candidate;
  }
  return join(`${safeTitle}-${Date.now()}`);
}

export interface WordSection {
  heading?: string;
  paragraphs?: string[];
  bullets?: string[];
  numbered?: string[];
  table?: { headers: string[]; rows: string[][] };
}

export interface WordDocumentData {
  title: string;
  subtitle?: string;
  sections: WordSection[];
}

export interface ExcelSheetData {
  name: string;
  rows: Array<Array<string | number | null>>;
  formulas?: Record<string, string>;
}

export interface ExcelWorkbookData {
  sheets: ExcelSheetData[];
}

export interface PptSlideData {
  layout?: "cover" | "kpi" | "bars" | "list" | "content";
  kicker?: string;
  title: string;
  subtitle?: string;
  bullets?: string[];
  ordered?: boolean;
  kpis?: Array<{ value: string; label: string }>;
  bars?: Array<{ label: string; value: number; text?: string }>;
  paragraphs?: string[];
}

export interface PptDeckData {
  slides: PptSlideData[];
}

function tryParseJsonObject(content: string): any | undefined {
  const trimmed = content.trim();
  if (!trimmed) return undefined;
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) return undefined;
  try {
    return JSON.parse(candidate);
  } catch {
    return undefined;
  }
}

function parseMarkdownTableBlock(lines: string[]): { headers: string[]; rows: string[][] } | undefined {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  if (clean.length < 2) return undefined;
  const splitRow = (line: string) =>
    line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  const headers = splitRow(clean[0]);
  const sep = splitRow(clean[1]);
  if (!headers.length || !sep.every((c) => /^:?-{2,}:?$/.test(c))) return undefined;
  const rows = clean.slice(2).map((line) => {
    const cells = splitRow(line);
    while (cells.length < headers.length) cells.push("");
    return cells.slice(0, headers.length);
  });
  return { headers, rows };
}

/** Parse structured Word JSON or fall back gracefully to Markdown sections/tables. */
export function parseWordDraft(content: string, fallbackTitle = "未命名文档"): WordDocumentData {
  const parsed = tryParseJsonObject(content);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.sections)) {
    const sections: WordSection[] = parsed.sections
      .filter((s: unknown): s is Record<string, any> => !!s && typeof s === "object")
      .map((s: Record<string, any>) => {
        const sec: WordSection = {};
        if (typeof s.heading === "string" && s.heading.trim()) sec.heading = s.heading.trim();
        if (Array.isArray(s.paragraphs)) {
          const p = s.paragraphs.map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
          if (p.length) sec.paragraphs = p;
        }
        if (Array.isArray(s.bullets)) {
          const b = s.bullets.map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
          if (b.length) sec.bullets = b;
        }
        if (Array.isArray(s.numbered)) {
          const n = s.numbered.map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
          if (n.length) sec.numbered = n;
        }
        if (s.table && typeof s.table === "object" && Array.isArray(s.table.headers) && Array.isArray(s.table.rows)) {
          sec.table = {
            headers: s.table.headers.map((h: unknown) => String(h ?? "")),
            rows: s.table.rows.map((r: unknown) =>
              Array.isArray(r) ? r.map((c: unknown) => String(c ?? "")) : [String(r ?? "")],
            ),
          };
        }
        return sec;
      });
    return {
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : fallbackTitle,
      subtitle: typeof parsed.subtitle === "string" && parsed.subtitle.trim() ? parsed.subtitle.trim() : undefined,
      sections: sections.length ? sections : [{ paragraphs: [""] }],
    };
  }

  // Fallback: parse Markdown lines into WordDocumentData.
  const lines = String(content ?? "").replace(/\r\n/g, "\n").split("\n");
  let title = fallbackTitle;
  let subtitle: string | undefined;
  const sections: WordSection[] = [];
  let current: WordSection = {};
  const flush = () => {
    if (
      current.heading ||
      current.paragraphs?.length ||
      current.bullets?.length ||
      current.numbered?.length ||
      current.table
    ) {
      sections.push(current);
      current = {};
    }
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }
    if (line.startsWith("# ") && !sections.length && !current.heading && title === fallbackTitle) {
      title = line.slice(2).trim() || fallbackTitle;
      i++;
      if (lines[i]?.trim().startsWith("> ")) {
        subtitle = lines[i].trim().slice(2).trim();
        i++;
      }
      continue;
    }
    if (/^#{2,4}\s+/.test(line)) {
      flush();
      current.heading = line.replace(/^#{2,4}\s+/, "").trim();
      i++;
      continue;
    }
    if (line.startsWith("|") && lines[i + 1]?.trim().startsWith("|")) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      const tbl = parseMarkdownTableBlock(tableLines);
      if (tbl) {
        if (current.table) flush();
        current.table = tbl;
        continue;
      }
    }
    if (/^[-*+]\s+/.test(line)) {
      (current.bullets ??= []).push(line.replace(/^[-*+]\s+/, "").trim());
      i++;
      continue;
    }
    if (/^\d+[.)]\s+/.test(line)) {
      (current.numbered ??= []).push(line.replace(/^\d+[.)]\s+/, "").trim());
      i++;
      continue;
    }
    (current.paragraphs ??= []).push(line);
    i++;
  }
  flush();
  return {
    title,
    subtitle,
    sections: sections.length ? sections : [{ paragraphs: [String(content ?? "").trim() || ""] }],
  };
}

export const EXCEL_MAX_ROWS = 1_048_576;
export const EXCEL_MAX_COLUMNS = 16_384;

export function excelColName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    n--;
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26);
  }
  return name;
}

export function excelCellPosition(ref: string): { row: number; column: number } | undefined {
  const match = /^([A-Z]{1,3})([1-9]\d*)$/i.exec(ref);
  if (!match) return;
  let column = 0;
  for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (column > EXCEL_MAX_COLUMNS || row > EXCEL_MAX_ROWS) return;
  return { row: row - 1, column: column - 1 };
}

function jsonCell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function textCell(text: string): string | number {
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) && text.length <= 15) return Number(text);
  return text;
}

function parseDelimitedRows(content: string): ExcelSheetData["rows"] {
  const header = content.match(/^(?:"(?:[^"]|"")*"|[^"\r\n])*/)?.[0] ?? "";
  const delimiter = header.replace(/"(?:[^"]|"")*"/g, "").includes("\t") ? "\t" : ",";
  const rows: ExcelSheetData["rows"] = [];
  let row: ExcelSheetData["rows"][number] = [];
  let field = "";
  let quoted = false;
  let inQuotes = false;
  const pushField = () => {
    row.push(quoted ? field : textCell(field.trim()));
    field = "";
    quoted = false;
  };
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch !== '"') field += ch;
      else if (content[i + 1] === '"') { field += '"'; i++; }
      else inQuotes = false;
    } else if (ch === delimiter || ch === "\n" || ch === "\r") {
      pushField();
      if (ch !== delimiter) {
        rows.push(row);
        row = [];
        if (ch === "\r" && content[i + 1] === "\n") i++;
      }
    } else if (ch === '"' && !field && !quoted) {
      quoted = inQuotes = true;
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw Error("表格中存在未闭合的引号");
  if (field || quoted || row.length) {
    pushField();
    rows.push(row);
  }
  return rows;
}

function sanitizeSheetName(name: unknown, index: number): string {
  const cleaned = String(name ?? "")
    .replace(/[\u0000-\u001f:\\/?*\[\]]/g, " ")
    .trim()
    .slice(0, 31)
    .replace(/^'+|'+$/g, "").trim();
  return cleaned || `Sheet${index + 1}`;
}

/** Parse structured Excel JSON, Markdown table, or CSV into workbook sheets. */
export function parseExcelDraft(content: string, fallbackTitle = "Sheet1"): ExcelWorkbookData {
  const parsed = tryParseJsonObject(content);
  if (parsed && typeof parsed === "object") {
    const rawSheets = Array.isArray(parsed)
      ? [{ name: sanitizeSheetName(fallbackTitle, 0), rows: parsed }]
      : Array.isArray(parsed.sheets)
        ? parsed.sheets
        : Array.isArray(parsed.rows)
          ? [parsed]
          : undefined;
    if (rawSheets && rawSheets.length) {
      const seen = new Set<string>();
      const sheets: ExcelSheetData[] = rawSheets.map((s: any, idx: number) => {
        let name = sanitizeSheetName(s?.name ?? (idx === 0 ? fallbackTitle : ""), idx);
        const base = name;
        for (let suffix = 2; seen.has(name.toLowerCase()); suffix++) {
          const end = `_${suffix}`;
          name = base.slice(0, 31 - end.length) + end;
        }
        seen.add(name.toLowerCase());
        const rows: Array<Array<string | number | null>> = Array.isArray(s?.rows)
          ? s.rows.map((r: unknown) =>
              Array.isArray(r) ? r.map(jsonCell) : [jsonCell(r)],
            )
          : [[]];
        const formulas: Record<string, string> | undefined =
          s?.formulas && typeof s.formulas === "object" && !Array.isArray(s.formulas)
            ? Object.fromEntries(
                Object.entries(s.formulas)
                  .filter(([k, v]) => excelCellPosition(k) && typeof v === "string")
                  .map(([k, v]) => [k.toUpperCase(), String(v)]),
              )
            : undefined;
        return { name, rows: rows.length ? rows : [[]], ...(formulas && Object.keys(formulas).length ? { formulas } : {}) };
      });
      return { sheets };
    }
  }

  // Try Markdown table fallback.
  const lines = String(content ?? "").replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim());
  const mdTbl = lines[0]?.includes("|") ? parseMarkdownTableBlock(lines) : undefined;
  if (mdTbl) {
    return {
      sheets: [
        {
          name: sanitizeSheetName(fallbackTitle, 0),
          rows: [mdTbl.headers, ...mdTbl.rows.map((r) => r.map(textCell))],
        },
      ],
    };
  }

  // CSV / TSV fallback.
  const rows = parseDelimitedRows(String(content ?? "").replace(/^\uFEFF/, ""));
  return {
    sheets: [
      {
        name: sanitizeSheetName(fallbackTitle, 0),
        rows: rows.length ? rows : [[""]],
      },
    ],
  };
}

/** Parse structured PPT JSON or `---` separated Markdown slides. */
export function parsePptDraft(content: string, fallbackTitle = "演示文稿"): PptDeckData {
  const parsed = tryParseJsonObject(content);
  const rawSlides = parsed && typeof parsed === "object"
    ? (Array.isArray(parsed) ? parsed : Array.isArray(parsed.slides) ? parsed.slides : undefined)
    : undefined;
  if (rawSlides && rawSlides.length) {
    const slides: PptSlideData[] = rawSlides
      .filter((s: unknown): s is Record<string, any> => !!s && typeof s === "object")
      .map((s: Record<string, any>, idx: number) => {
        const layout = ["cover", "kpi", "bars", "list", "content"].includes(s.layout)
          ? (s.layout as PptSlideData["layout"])
          : idx === 0 && !s.bullets && !s.kpis && !s.bars
            ? "cover"
            : Array.isArray(s.kpis) && s.kpis.length
              ? "kpi"
              : Array.isArray(s.bars) && s.bars.length
                ? "bars"
                : Array.isArray(s.bullets) && s.bullets.length
                  ? "list"
                  : "content";
        return {
          layout,
          kicker: typeof s.kicker === "string" ? s.kicker.trim() : undefined,
          title: typeof s.title === "string" && s.title.trim() ? s.title.trim() : idx === 0 ? fallbackTitle : `第 ${idx + 1} 页`,
          subtitle: typeof s.subtitle === "string" ? s.subtitle.trim() : undefined,
          ordered: s.ordered === true,
          bullets: Array.isArray(s.bullets) ? s.bullets.map((x: unknown) => String(x ?? "").trim()).filter(Boolean) : undefined,
          paragraphs: Array.isArray(s.paragraphs) ? s.paragraphs.map((x: unknown) => String(x ?? "").trim()).filter(Boolean) : undefined,
          kpis: Array.isArray(s.kpis)
            ? s.kpis
                .filter((k: unknown): k is Record<string, any> => !!k && typeof k === "object")
                .map((k: Record<string, any>) => ({ value: String(k.value ?? ""), label: String(k.label ?? "") }))
            : undefined,
          bars: Array.isArray(s.bars)
            ? s.bars
                .filter((b: unknown): b is Record<string, any> => !!b && typeof b === "object")
                .map((b: Record<string, any>) => ({
                  label: String(b.label ?? ""),
                  value: Math.max(0, Math.min(100, Number(b.value) || 0)),
                  text: typeof b.text === "string" ? b.text : undefined,
                }))
            : undefined,
        };
      });
    if (slides.length) return { slides };
  }

  // Fallback: `---` separated Markdown slides.
  const chunks = String(content ?? "")
    .replace(/\r\n/g, "\n")
    .split(/\n---+\n/)
    .map((c) => c.trim())
    .filter(Boolean);
  const slides: PptSlideData[] = (chunks.length ? chunks : [fallbackTitle]).map((chunk, idx) => {
    const lines = chunk.split("\n").map((l) => l.trim()).filter(Boolean);
    let title = idx === 0 ? fallbackTitle : `第 ${idx + 1} 页`;
    const bullets: string[] = [];
    const paragraphs: string[] = [];
    let ordered = false;
    for (const line of lines) {
      if (/^#{1,3}\s+/.test(line) && (idx > 0 || title === fallbackTitle)) {
        title = line.replace(/^#{1,3}\s+/, "").trim();
      } else if (/^[-*+]\s+/.test(line)) {
        bullets.push(line.replace(/^[-*+]\s+/, "").trim());
      } else if (/^\d+[.)]\s+/.test(line)) {
        ordered = true;
        bullets.push(line.replace(/^\d+[.)]\s+/, "").trim());
      } else {
        paragraphs.push(line);
      }
    }
    return {
      layout: idx === 0 && !bullets.length ? "cover" : bullets.length ? "list" : "content",
      title,
      subtitle: idx === 0 ? paragraphs[0] : undefined,
      ordered,
      ...(bullets.length ? { bullets } : {}),
      ...(paragraphs.length && idx > 0 ? { paragraphs } : {}),
    };
  });
  return { slides };
}

export function parseCanvasDraft(content: string): CanvasData {
  try {
    return parseCanvas(content);
  } catch {
    const preview = canvasPreview(tryParseJsonObject(content));
    if (preview) {
      return { nodes: preview.nodes, edges: preview.edges ?? [] };
    }
    return { nodes: [], edges: [] };
  }
}

export function normalizeArtifactContent(kind: ArtifactKind, content: string, _title?: string): string {
  const bytes = artifactByteLength(content);
  if (bytes > ARTIFACT_CONTENT_LIMIT) {
    throw Error("产物内容超过 512 KiB 上限");
  }
  if (!content.trim()) {
    throw Error("产物内容不能为空");
  }
  if (kind === "canvas") {
    const parsed = parseCanvas(content);
    const pretty = JSON.stringify(parsed, null, 2);
    return artifactByteLength(pretty) <= ARTIFACT_CONTENT_LIMIT ? pretty : JSON.stringify(parsed);
  }
  if (kind === "svg") {
    if (!/<svg[\s>]/i.test(content)) {
      throw Error("SVG 内容必须包含 <svg> 根元素");
    }
    return content;
  }
  return content;
}

export function upsertArtifactVersion(
  list: ArtifactRecord[],
  input: {
    id?: string;
    kind: ArtifactKind;
    title: string;
    content: string;
    suggestedFolder?: string;
    summary?: string;
    now: string;
  },
): { record: ArtifactRecord; version: number } {
  const meta = ARTIFACT_KIND_META[input.kind];
  const title = sanitizeArtifactTitle(input.title);
  const inputId = input.id?.trim();
  const existing = inputId ? list.find((item) => item.id === inputId) : undefined;
  if (existing) {
    if (existing.kind !== input.kind) {
      throw Error(`产物类型不匹配：已有类型为 ${ARTIFACT_KIND_META[existing.kind].label}`);
    }
    const nextVersion = (existing.versions.at(-1)?.version ?? 0) + 1;
    existing.title = title;
    existing.status = "draft";
    delete existing.savedPath;
    if (input.suggestedFolder !== undefined) existing.suggestedFolder = input.suggestedFolder;
    existing.updatedAt = input.now;
    existing.stage = undefined;
    existing.versions.push({
      version: nextVersion,
      content: input.content,
      title,
      at: input.now,
      summary: input.summary,
    });
    if (existing.versions.length > ARTIFACT_MAX_VERSIONS) {
      const old = existing.versions.findIndex((version) => !version.pendingPath);
      if (old >= 0 && old < existing.versions.length - 1) existing.versions.splice(old, 1);
    }
    return { record: existing, version: nextVersion };
  }
  const id = inputId || `art-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const record: ArtifactRecord = {
    id,
    kind: input.kind,
    title,
    ext: meta.ext,
    status: "draft",
    versions: [
      {
        version: 1,
        content: input.content,
      title,
        at: input.now,
        summary: input.summary,
      },
    ],
    ...(input.suggestedFolder ? { suggestedFolder: input.suggestedFolder } : {}),
    createdAt: input.now,
    updatedAt: input.now,
  };
  list.push(record);
  return { record, version: 1 };
}

export function artifactVersionContent(record: ArtifactRecord, version?: number): ArtifactVersion | undefined {
  if (!record.versions.length) return undefined;
  if (version === undefined) return record.versions.at(-1);
  return record.versions.find((v) => v.version === version);
}

/** Old records stored a path without identifying which revision was exported. */
export function migrateArtifactVersionState(record: ArtifactRecord): ArtifactRecord {
  const latest = record.versions.at(-1);
  if (latest && record.savedPath && !latest.savedPath) {
    if (record.status === "saved" && record.versions.length === 1 && latest.version === 1) latest.savedPath = record.savedPath;
    else record.legacySavedPath ??= record.savedPath;
  }
  if (latest && record.status === "discarded") latest.discarded = true;
  for (const version of record.versions) version.title ??= record.title;
  syncArtifactStatus(record);
  return record;
}

export function syncArtifactStatus(record: ArtifactRecord) {
  const latest = record.versions.at(-1);
  record.status = latest?.savedPath ? "saved" : latest?.discarded ? "discarded" : "draft";
  record.savedPath = latest?.savedPath;
}

// The preview may redraw the same revision when switching tabs, sheets or slides.
const wordPreview = memoizeDraft(parseWordDraft);
const excelPreview = memoizeDraft(parseExcelDraft);
const pptPreview = memoizeDraft(parsePptDraft);

function memoizeDraft<T>(parse: (content: string, title: string) => T) {
  let last: { content: string; title: string; result: T } | undefined;
  return (content: string, title: string) => {
    if (last?.content !== content || last.title !== title) last = { content, title, result: parse(content, title) };
    return last.result;
  };
}

export function artifactOfficePreview(kind: "word", content: string, title: string): WordDocumentData;
export function artifactOfficePreview(kind: "excel", content: string, title: string): ExcelWorkbookData;
export function artifactOfficePreview(kind: "ppt", content: string, title: string): PptDeckData;
export function artifactOfficePreview(kind: "word" | "excel" | "ppt", content: string, title: string) {
  return (kind === "word" ? wordPreview : kind === "excel" ? excelPreview : pptPreview)(content, title);
}

/** Keep headings with their sections. References and HTML can connect distant blocks. */
export function splitArtifactStreamSections(source: string): string[] {
  if (/^\s*\[(?:[^\]\n]+)\]:/m.test(source) || /^\s*<(?:[A-Za-z!/?])/m.test(source)) return [source];
  const result: string[] = [];
  let fence: string | undefined;
  let start = 0;
  let offset = 0;
  let headings = 0;
  let paragraph = false;
  let blank = true;
  for (const line of source.split("\n")) {
    const plain = /^[\p{L}\p{N}](?![.)]\s)/u.test(line) && !/[|]/.test(line);
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    } else if (marker) {
      fence = marker[1];
    } else if (offset > 0 && blank) {
      const heading = /^#{1,6}\s+\S/.test(line);
      if ((heading && ++headings === 6) || (plain && paragraph && offset - start >= 2_048)) {
        result.push(source.slice(start, offset));
        start = offset;
        headings = 0;
      }
    }
    blank = !line.trim();
    if (!blank) paragraph = plain && !fence;
    offset += line.length + 1;
  }
  result.push(source.slice(start));
  return result;
}
