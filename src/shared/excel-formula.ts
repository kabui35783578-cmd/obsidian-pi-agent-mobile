import type { ExcelWorkbookData } from "./artifacts.ts";

export type ExcelEvalValue = number | string | boolean;

const MAX_RANGE_CELLS = 100_000;
const EXCEL_MAX_ROWS = 1_048_576;
const EXCEL_MAX_COLS = 16_384;
const ERROR_PREFIX = "#";

function isErrorValue(v: ExcelEvalValue | undefined): v is `#${string}` {
  return typeof v === "string" && /^#[A-Z0-9/!]+$/i.test(v);
}

function parseRef(ref: string): { row: number; col: number; norm: string } | undefined {
  const clean = ref.replace(/\$/g, "").trim();
  const match = /^([A-Z]{1,3})([1-9]\d*)$/i.exec(clean);
  if (!match) return undefined;
  const colStr = match[1].toUpperCase();
  let col = 0;
  for (const ch of colStr) col = col * 26 + ch.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (col < 1 || col > EXCEL_MAX_COLS || row < 1 || row > EXCEL_MAX_ROWS) return undefined;
  return { row: row - 1, col: col - 1, norm: `${colStr}${row}` };
}

function colName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    n--;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

type Token =
  | { type: "num"; value: number }
  | { type: "str"; value: string }
  | { type: "ident"; value: string }
  | { type: "ref"; sheet?: string; ref: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" }
  | { type: "colon" };

function tokenize(expr: string): Token[] | undefined {
  const tokens: Token[] = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // String literal "..."
    if (ch === '"') {
      let s = "";
      i++;
      let closed = false;
      while (i < len) {
        if (expr[i] === '"') {
          if (expr[i + 1] === '"') {
            s += '"';
            i += 2;
          } else {
            closed = true;
            i++;
            break;
          }
        } else {
          s += expr[i++];
        }
      }
      if (!closed) return undefined;
      tokens.push({ type: "str", value: s });
      continue;
    }

    // Quoted sheet name 'Sheet Name'!A1
    if (ch === "'") {
      let sheet = "";
      i++;
      let closed = false;
      while (i < len) {
        if (expr[i] === "'") {
          if (expr[i + 1] === "'") {
            sheet += "'";
            i += 2;
          } else {
            closed = true;
            i++;
            break;
          }
        } else {
          sheet += expr[i++];
        }
      }
      if (!closed || expr[i] !== "!") return undefined;
      i++; // skip '!'
      const refMatch = /^\$?[A-Za-z]{1,3}\$?[1-9]\d*/.exec(expr.slice(i));
      if (!refMatch) return undefined;
      i += refMatch[0].length;
      tokens.push({ type: "ref", sheet, ref: refMatch[0] });
      continue;
    }

    // Number literal
    if (/\d/.test(ch) || (ch === "." && /\d/.test(expr[i + 1] ?? ""))) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(expr.slice(i));
      if (!m) return undefined;
      const num = Number(m[0]);
      if (!Number.isFinite(num)) return undefined;
      i += m[0].length;
      tokens.push({ type: "num", value: num });
      continue;
    }

    // Two-character comparison operators
    const two = expr.slice(i, i + 2);
    if (two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }

    if ("+-*/^&=<>".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    if (ch === ":") {
      tokens.push({ type: "colon" });
      i++;
      continue;
    }

    // Sheet!Ref, $Ref, or Identifier/Function
    const refOrIdent = /^(?:\$?[A-Za-z_][A-Za-z0-9_.]*(?:\$[1-9]\d*)?)(?:!\$?[A-Za-z]{1,3}\$?[1-9]\d*)?/.exec(
      expr.slice(i),
    );
    if (refOrIdent) {
      const raw = refOrIdent[0];
      i += raw.length;
      const bangIdx = raw.indexOf("!");
      if (bangIdx !== -1) {
        const sheet = raw.slice(0, bangIdx);
        const ref = raw.slice(bangIdx + 1);
        if (!parseRef(ref)) return undefined;
        tokens.push({ type: "ref", sheet, ref });
      } else if (parseRef(raw) && expr[i] !== "(") {
        tokens.push({ type: "ref", ref: raw });
      } else {
        tokens.push({ type: "ident", value: raw });
      }
      continue;
    }

    return undefined;
  }

  return tokens;
}

type EvalArg =
  | { kind: "scalar"; value: ExcelEvalValue | undefined }
  | {
      kind: "range";
      values: Array<ExcelEvalValue | undefined>;
      entries: Array<{ dr: number; dc: number; value: ExcelEvalValue | undefined }>;
      sheetIdx: number;
      rMin: number;
      cMin: number;
    };

function toNumber(v: ExcelEvalValue | undefined): number | undefined {
  if (v === undefined) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v ? 1 : 0;
  const trimmed = v.trim();
  if (!trimmed) return 0;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function toBool(v: ExcelEvalValue | undefined): boolean | undefined {
  if (v === undefined) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const upper = v.trim().toUpperCase();
  if (upper === "TRUE") return true;
  if (upper === "FALSE") return false;
  return undefined;
}

function toText(v: ExcelEvalValue | undefined): string {
  if (v === undefined) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

function compareValues(a: ExcelEvalValue | undefined, b: ExcelEvalValue | undefined): number {
  const va = a ?? "";
  const vb = b ?? "";
  if (typeof va === "number" && typeof vb === "number") return va - vb;
  if (typeof va === "boolean" && typeof vb === "boolean") return Number(va) - Number(vb);
  if (typeof va === "number" && typeof vb === "string") {
    const nb = vb.trim() === "" ? 0 : Number(vb);
    if (Number.isFinite(nb) && vb.trim() !== "") return va - nb;
    return -1;
  }
  if (typeof va === "string" && typeof vb === "number") {
    const na = va.trim() === "" ? 0 : Number(va);
    if (Number.isFinite(na) && va.trim() !== "") return na - vb;
    return 1;
  }
  const sa = toText(va).toLowerCase();
  const sb = toText(vb).toLowerCase();
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matchesCriteria(value: ExcelEvalValue | undefined, criteria: ExcelEvalValue | undefined): boolean {
  if (criteria === undefined) return value === undefined || value === "";
  if (typeof criteria === "number" || typeof criteria === "boolean") {
    return compareValues(value, criteria) === 0;
  }
  const raw = String(criteria);
  const opMatch = /^(<=|>=|<>|<|>|=)(.*)$/.exec(raw);
  if (opMatch) {
    const op = opMatch[1];
    const rhsRaw = opMatch[2].trim();
    const rhsNum = rhsRaw !== "" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(rhsRaw) ? Number(rhsRaw) : undefined;
    const rhs: ExcelEvalValue = rhsNum !== undefined && Number.isFinite(rhsNum) ? rhsNum : rhsRaw;
    if (op === "<>" || op === "=") {
      const eq = compareValues(value, rhs) === 0;
      return op === "=" ? eq : !eq;
    }
    const cmp = compareValues(value, rhs);
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    return cmp >= 0;
  }
  if (/[*?]/.test(raw)) {
    const escaped = raw.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    return new RegExp(`^${escaped}$`, "i").test(toText(value));
  }
  return compareValues(value, raw) === 0;
}

export function formatExcelEvalValue(value: ExcelEvalValue): string {
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return value;
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);
  const cleaned = Number(value.toPrecision(12));
  return String(cleaned);
}

export function evaluateExcelWorkbook(book: ExcelWorkbookData): Map<number, Map<string, ExcelEvalValue>> {
  const results = new Map<number, Map<string, ExcelEvalValue>>();
  const sheetByName = new Map<string, number>();
  const sheetIndices = book.sheets.map((sheet, idx) => {
    sheetByName.set(sheet.name.toLowerCase(), idx);
    const cache = new Map<string, ExcelEvalValue>();
    results.set(idx, cache);
    const populatedRows = new Set<number>();
    const formulaMap = new Map<string, string>();
    sheet.rows.forEach((row, r) => {
      if (row.some((cell) => cell !== null && cell !== undefined && cell !== "")) {
        populatedRows.add(r);
      }
    });
    for (const [rawRef, rawFormula] of Object.entries(sheet.formulas ?? {})) {
      const parsed = parseRef(rawRef);
      if (!parsed) continue;
      const body = rawFormula.replace(/^=/, "").trim();
      if (!body) continue;
      formulaMap.set(parsed.norm, body);
      populatedRows.add(parsed.row);
    }
    return { sheet, idx, cache, populatedRows, formulaMap };
  });

  const visiting = new Set<string>();
  const resolvedSet = new Set<string>();

  function evalCell(sheetIdx: number, normRef: string): ExcelEvalValue | undefined {
    const info = sheetIndices[sheetIdx];
    if (!info) return undefined;
    const key = `${sheetIdx}!${normRef}`;
    if (resolvedSet.has(key)) return info.cache.get(normRef);
    if (visiting.has(key)) return undefined;

    const formula = info.formulaMap.get(normRef);
    if (formula !== undefined) {
      visiting.add(key);
      let val: ExcelEvalValue | undefined;
      try {
        val = evalFormulaString(sheetIdx, formula);
      } finally {
        visiting.delete(key);
      }
      resolvedSet.add(key);
      if (val !== undefined) info.cache.set(normRef, val);
      return val;
    }

    const pos = parseRef(normRef);
    if (!pos) return undefined;
    const raw = info.sheet.rows[pos.row]?.[pos.col];
    if (raw === null || raw === undefined || raw === "") return undefined;
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
    if (typeof raw === "string") return raw;
    return undefined;
  }

  function resolveSheetIndex(currentIdx: number, sheetName?: string): number | undefined {
    if (!sheetName) return currentIdx;
    return sheetByName.get(sheetName.toLowerCase());
  }

  function collectRange(
    sheetIdx: number,
    startRef: { row: number; col: number },
    endRef: { row: number; col: number },
  ):
    | {
        values: Array<ExcelEvalValue | undefined>;
        entries: Array<{ dr: number; dc: number; value: ExcelEvalValue | undefined }>;
        rMin: number;
        cMin: number;
      }
    | undefined {
    const info = sheetIndices[sheetIdx];
    if (!info) return undefined;
    const rMin = Math.min(startRef.row, endRef.row);
    const rMax = Math.max(startRef.row, endRef.row);
    const cMin = Math.min(startRef.col, endRef.col);
    const cMax = Math.max(startRef.col, endRef.col);

    // Collect only populated rows and columns within bounds to stay fast on sparse huge ranges like A1:XFD1048576.
    const rowCols = new Map<number, Set<number>>();
    for (const r of info.populatedRows) {
      if (r < rMin || r > rMax) continue;
      const rowData = info.sheet.rows[r];
      if (!rowData) continue;
      const limit = Math.min(cMax, rowData.length - 1);
      for (let c = cMin; c <= limit; c++) {
        const v = rowData[c];
        if (v !== null && v !== undefined && v !== "") {
          let cols = rowCols.get(r);
          if (!cols) rowCols.set(r, cols = new Set());
          cols.add(c);
        }
      }
    }
    for (const norm of info.formulaMap.keys()) {
      const pos = parseRef(norm);
      if (!pos || pos.row < rMin || pos.row > rMax || pos.col < cMin || pos.col > cMax) continue;
      let cols = rowCols.get(pos.row);
      if (!cols) rowCols.set(pos.row, cols = new Set());
      cols.add(pos.col);
    }

    const values: Array<ExcelEvalValue | undefined> = [];
    const entries: Array<{ dr: number; dc: number; value: ExcelEvalValue | undefined }> = [];
    const sortedRows = [...rowCols.keys()].sort((a, b) => a - b);
    for (const r of sortedRows) {
      const cols = [...rowCols.get(r)!].sort((a, b) => a - b);
      for (const c of cols) {
        if (values.length >= MAX_RANGE_CELLS) return undefined;
        const value = evalCell(sheetIdx, `${colName(c)}${r + 1}`);
        values.push(value);
        entries.push({ dr: r - rMin, dc: c - cMin, value });
      }
    }
    return { values, entries, rMin, cMin };
  }

  function evalFormulaString(sheetIdx: number, formula: string): ExcelEvalValue | undefined {
    const parsedTokens = tokenize(formula);
    if (!parsedTokens || !parsedTokens.length) return undefined;
    const tokenList = parsedTokens;
    let cursor = 0;
    const peek = () => tokenList[cursor];
    const next = () => tokenList[cursor++];

    function parseComparison(): ExcelEvalValue | undefined {
      let left = parseConcat();
      while (true) {
        const tok = peek();
        if (tok?.type !== "op" || !["=", "<>", "<", "<=", ">", ">="].includes(tok.value)) break;
        next();
        const right = parseConcat();
        if (isErrorValue(left)) return left;
        if (isErrorValue(right)) return right;
        if (left === undefined && right === undefined && tok.value !== "=" && tok.value !== "<>") {
          return false;
        }
        const cmp = compareValues(left, right);
        switch (tok.value) {
          case "=": left = cmp === 0; break;
          case "<>": left = cmp !== 0; break;
          case "<": left = cmp < 0; break;
          case "<=": left = cmp <= 0; break;
          case ">": left = cmp > 0; break;
          case ">=": left = cmp >= 0; break;
        }
      }
      return left;
    }

    function parseConcat(): ExcelEvalValue | undefined {
      let left = parseAddSub();
      while (peek()?.type === "op" && (peek() as { value: string }).value === "&") {
        next();
        const right = parseAddSub();
        if (isErrorValue(left)) return left;
        if (isErrorValue(right)) return right;
        left = toText(left) + toText(right);
      }
      return left;
    }

    function parseAddSub(): ExcelEvalValue | undefined {
      let left = parseMulDiv();
      while (true) {
        const tok = peek();
        if (tok?.type !== "op" || (tok.value !== "+" && tok.value !== "-")) break;
        next();
        const right = parseMulDiv();
        if (isErrorValue(left)) return left;
        if (isErrorValue(right)) return right;
        const a = toNumber(left);
        const b = toNumber(right);
        if (a === undefined || b === undefined) return undefined;
        left = tok.value === "+" ? a + b : a - b;
      }
      return left;
    }

    function parseMulDiv(): ExcelEvalValue | undefined {
      let left = parsePow();
      while (true) {
        const tok = peek();
        if (tok?.type !== "op" || (tok.value !== "*" && tok.value !== "/")) break;
        next();
        const right = parsePow();
        if (isErrorValue(left)) return left;
        if (isErrorValue(right)) return right;
        const a = toNumber(left);
        const b = toNumber(right);
        if (a === undefined || b === undefined) return undefined;
        if (tok.value === "/") {
          if (b === 0) return `${ERROR_PREFIX}DIV/0!`;
          left = a / b;
        } else {
          left = a * b;
        }
      }
      return left;
    }

    function parsePow(): ExcelEvalValue | undefined {
      const base = parseUnary();
      if (peek()?.type === "op" && (peek() as { value: string }).value === "^") {
        next();
        const exp = parsePow();
        if (isErrorValue(base)) return base;
        if (isErrorValue(exp)) return exp;
        const a = toNumber(base);
        const b = toNumber(exp);
        if (a === undefined || b === undefined) return undefined;
        const res = Math.pow(a, b);
        return Number.isFinite(res) ? res : undefined;
      }
      return base;
    }

    function parseUnary(): ExcelEvalValue | undefined {
      const tok = peek();
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        next();
        const val = parseUnary();
        if (isErrorValue(val)) return val;
        const n = toNumber(val);
        if (n === undefined) return undefined;
        return tok.value === "-" ? -n : n;
      }
      return parsePrimary();
    }

    function parsePrimary(): ExcelEvalValue | undefined {
      const tok = peek();
      if (!tok) return undefined;
      if (tok.type === "num" || tok.type === "str") {
        next();
        return tok.value;
      }
      if (tok.type === "lparen") {
        next();
        const inner = parseComparison();
        if (peek()?.type !== "rparen") return undefined;
        next();
        return inner;
      }
      if (tok.type === "ref") {
        next();
        const targetSheet = resolveSheetIndex(sheetIdx, tok.sheet);
        if (targetSheet === undefined) return undefined;
        const pos = parseRef(tok.ref);
        if (!pos) return undefined;
        return evalCell(targetSheet, pos.norm);
      }
      if (tok.type === "ident") {
        next();
        const upper = tok.value.toUpperCase();
        if (peek()?.type !== "lparen") {
          if (upper === "TRUE") return true;
          if (upper === "FALSE") return false;
          return undefined;
        }
        next(); // '('
        const args: EvalArg[] = [];
        if (peek()?.type !== "rparen") {
          while (true) {
            const argStart = peek();
            if (argStart?.type === "ref" && tokenList[cursor + 1]?.type === "colon") {
              const startTok = next() as { type: "ref"; sheet?: string; ref: string };
              next(); // ':'
              const endTok = peek();
              if (endTok?.type !== "ref") return undefined;
              next();
              const targetSheet = resolveSheetIndex(sheetIdx, startTok.sheet ?? endTok.sheet);
              const startPos = parseRef(startTok.ref);
              const endPos = parseRef(endTok.ref);
              if (targetSheet === undefined || !startPos || !endPos) return undefined;
              const collected = collectRange(targetSheet, startPos, endPos);
              if (!collected) return undefined;
              args.push({ kind: "range", sheetIdx: targetSheet, ...collected });
            } else {
              const val = parseComparison();
              args.push({ kind: "scalar", value: val });
            }
            if (peek()?.type === "comma") {
              next();
              continue;
            }
            break;
          }
        }
        if (peek()?.type !== "rparen") return undefined;
        next(); // ')'
        return callFunction(upper, args);
      }
      return undefined;
    }

    const res = parseComparison();
    if (cursor !== tokenList.length) return undefined;
    return res;
  }

  function callFunction(name: string, args: EvalArg[]): ExcelEvalValue | undefined {
    const flattenNumeric = (list: EvalArg[]): { nums: number[]; err?: string } => {
      const nums: number[] = [];
      for (const arg of list) {
        if (arg.kind === "range") {
          for (const v of arg.values) {
            if (isErrorValue(v)) return { nums, err: v };
            if (typeof v === "number" && Number.isFinite(v)) nums.push(v);
          }
        } else {
          if (isErrorValue(arg.value)) return { nums, err: arg.value };
          if (typeof arg.value === "number" && Number.isFinite(arg.value)) nums.push(arg.value);
          else if (typeof arg.value === "boolean") nums.push(arg.value ? 1 : 0);
          else if (typeof arg.value === "string") {
            const n = toNumber(arg.value);
            if (n !== undefined && arg.value.trim() !== "") nums.push(n);
          }
        }
      }
      return { nums };
    };

    const scalarAt = (i: number): ExcelEvalValue | undefined => {
      const arg = args[i];
      if (!arg) return undefined;
      return arg.kind === "scalar" ? arg.value : arg.values[0];
    };

    switch (name) {
      case "SUM": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        return nums.reduce((acc, n) => acc + n, 0);
      }
      case "PRODUCT": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        return nums.length ? nums.reduce((acc, n) => acc * n, 1) : 0;
      }
      case "AVERAGE":
      case "AVG": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        if (!nums.length) return `${ERROR_PREFIX}DIV/0!`;
        return nums.reduce((acc, n) => acc + n, 0) / nums.length;
      }
      case "COUNT": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        return nums.length;
      }
      case "COUNTA": {
        let count = 0;
        for (const arg of args) {
          const items = arg.kind === "range" ? arg.values : [arg.value];
          for (const v of items) {
            if (v !== undefined && v !== "") count++;
          }
        }
        return count;
      }
      case "MIN": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        return nums.length ? Math.min(...nums) : 0;
      }
      case "MAX": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        return nums.length ? Math.max(...nums) : 0;
      }
      case "MEDIAN": {
        const { nums, err } = flattenNumeric(args);
        if (err) return err;
        if (!nums.length) return undefined;
        nums.sort((a, b) => a - b);
        const mid = Math.floor(nums.length / 2);
        return nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid];
      }
      case "ABS": {
        const v = scalarAt(0);
        if (isErrorValue(v)) return v;
        const n = toNumber(v);
        return n === undefined ? undefined : Math.abs(n);
      }
      case "INT": {
        const v = scalarAt(0);
        if (isErrorValue(v)) return v;
        const n = toNumber(v);
        return n === undefined ? undefined : Math.floor(n);
      }
      case "MOD": {
        const v1 = scalarAt(0);
        const v2 = scalarAt(1);
        if (isErrorValue(v1)) return v1;
        if (isErrorValue(v2)) return v2;
        const n = toNumber(v1);
        const d = toNumber(v2);
        if (n === undefined || d === undefined) return undefined;
        if (d === 0) return `${ERROR_PREFIX}DIV/0!`;
        return n - d * Math.floor(n / d);
      }
      case "ROUND":
      case "ROUNDUP":
      case "ROUNDDOWN": {
        const v1 = scalarAt(0);
        const v2 = args.length > 1 ? scalarAt(1) : 0;
        if (isErrorValue(v1)) return v1;
        if (isErrorValue(v2)) return v2;
        const n = toNumber(v1);
        const digits = toNumber(v2);
        if (n === undefined || digits === undefined) return undefined;
        const d = Math.trunc(digits);
        const factor = Math.pow(10, d);
        if (!Number.isFinite(factor) || factor === 0) return undefined;
        const scaled = n * factor;
        let rounded: number;
        if (name === "ROUND") rounded = Math.round(scaled);
        else if (name === "ROUNDUP") rounded = scaled >= 0 ? Math.ceil(scaled) : Math.floor(scaled);
        else rounded = Math.trunc(scaled);
        return rounded / factor;
      }
      case "IF": {
        if (args.length < 2) return undefined;
        const condVal = scalarAt(0);
        if (isErrorValue(condVal)) return condVal;
        const cond = toBool(condVal);
        if (cond === undefined) return undefined;
        if (cond) return scalarAt(1);
        return args.length >= 3 ? scalarAt(2) : false;
      }
      case "IFERROR": {
        if (args.length < 2) return undefined;
        const val = scalarAt(0);
        if (val === undefined || isErrorValue(val)) return scalarAt(1);
        return val;
      }
      case "AND": {
        let saw = false;
        for (const arg of args) {
          const items = arg.kind === "range" ? arg.values : [arg.value];
          for (const v of items) {
            if (isErrorValue(v)) return v;
            if (v === undefined && arg.kind === "range") continue;
            const b = toBool(v);
            if (b === undefined) continue;
            saw = true;
            if (!b) return false;
          }
        }
        return saw ? true : undefined;
      }
      case "OR": {
        let saw = false;
        for (const arg of args) {
          const items = arg.kind === "range" ? arg.values : [arg.value];
          for (const v of items) {
            if (isErrorValue(v)) return v;
            if (v === undefined && arg.kind === "range") continue;
            const b = toBool(v);
            if (b === undefined) continue;
            saw = true;
            if (b) return true;
          }
        }
        return saw ? false : undefined;
      }
      case "NOT": {
        const v = scalarAt(0);
        if (isErrorValue(v)) return v;
        const b = toBool(v);
        return b === undefined ? undefined : !b;
      }
      case "COUNTIF": {
        if (args.length < 2) return undefined;
        const range = args[0].kind === "range" ? args[0].values : [args[0].value];
        const criteria = scalarAt(1);
        if (isErrorValue(criteria)) return criteria;
        let count = 0;
        for (const v of range) {
          if (matchesCriteria(v, criteria)) count++;
        }
        return count;
      }
      case "SUMIF": {
        if (args.length < 2) return undefined;
        const criteria = scalarAt(1);
        if (isErrorValue(criteria)) return criteria;
        const condArg = args[0];
        const sumArg = args.length >= 3 ? args[2] : condArg;
        if (condArg.kind === "range" && sumArg.kind === "range") {
          let sum = 0;
          for (const entry of condArg.entries) {
            if (matchesCriteria(entry.value, criteria)) {
              const target = evalCell(
                sumArg.sheetIdx,
                `${colName(sumArg.cMin + entry.dc)}${sumArg.rMin + entry.dr + 1}`,
              );
              if (isErrorValue(target)) return target;
              if (typeof target === "number" && Number.isFinite(target)) sum += target;
            }
          }
          return sum;
        }
        const condRange = condArg.kind === "range" ? condArg.values : [condArg.value];
        const sumRange = sumArg.kind === "range" ? sumArg.values : [sumArg.value];
        let sum = 0;
        for (let idx = 0; idx < condRange.length; idx++) {
          if (matchesCriteria(condRange[idx], criteria)) {
            const target = sumRange[idx];
            if (isErrorValue(target)) return target;
            if (typeof target === "number" && Number.isFinite(target)) sum += target;
          }
        }
        return sum;
      }
      case "CONCAT":
      case "CONCATENATE": {
        let out = "";
        for (const arg of args) {
          const items = arg.kind === "range" ? arg.values : [arg.value];
          for (const v of items) {
            if (isErrorValue(v)) return v;
            out += toText(v);
          }
        }
        return out;
      }
      case "LEN": {
        const v = scalarAt(0);
        if (isErrorValue(v)) return v;
        return toText(v).length;
      }
      case "LEFT": {
        const v = scalarAt(0);
        const count = args.length > 1 ? toNumber(scalarAt(1)) : 1;
        if (isErrorValue(v)) return v;
        if (count === undefined || count < 0) return undefined;
        return toText(v).slice(0, Math.trunc(count));
      }
      case "RIGHT": {
        const v = scalarAt(0);
        const count = args.length > 1 ? toNumber(scalarAt(1)) : 1;
        if (isErrorValue(v)) return v;
        if (count === undefined || count < 0) return undefined;
        const s = toText(v);
        const n = Math.trunc(count);
        return n === 0 ? "" : s.slice(-n);
      }
      case "TRIM": {
        const v = scalarAt(0);
        if (isErrorValue(v)) return v;
        return toText(v).trim().replace(/\s+/g, " ");
      }
      default:
        return undefined;
    }
  }

  for (const info of sheetIndices) {
    for (const normRef of info.formulaMap.keys()) {
      evalCell(info.idx, normRef);
    }
  }

  return results;
}
