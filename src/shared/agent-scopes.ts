import { agentPolicy } from "./agent-policy.ts";
import type { AgentRecord } from "./types.ts";

export type ScopeBoundary = string | readonly string[];

const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/** Validate and normalize a vault-relative folder path for an assistant's scope. */
export function normalizeScopeFolder(input: string): string {
  if (
    typeof input !== "string" ||
    input.includes("\0") ||
    /[\x00-\x1f<>:"|?*]/.test(input) ||
    /^[\\/]/.test(input)
  )
    throw new Error("负责文件夹路径无效");
  const value = input.replace(/\\/g, "/");
  const segments = value.split("/").filter(Boolean);
  if (!segments.length) throw new Error("负责文件夹不能为空");
  for (const segment of segments) {
    if (
      segment === "." ||
      segment === ".." ||
      segment.startsWith(".") ||
      segment.endsWith(" ") ||
      segment.endsWith(".") ||
      segment.toLowerCase() === "node_modules" ||
      RESERVED_WINDOWS_NAME.test(segment)
    )
      throw new Error("负责文件夹包含受限或非法名称");
  }
  const normalized = segments.join("/");
  if (normalized.toLowerCase().endsWith(".agent"))
    throw new Error("负责文件夹不能以 .agent 结尾");
  return normalized;
}

/** Validate, normalize, and case-insensitively deduplicate a list of folder scopes. */
export function normalizeScopeFolders(
  input: readonly unknown[],
  max = 50,
): string[] {
  if (!Array.isArray(input)) throw new Error("负责文件夹列表无效");
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of input) {
    if (typeof entry !== "string") throw new Error("负责文件夹格式无效");
    const normalized = normalizeScopeFolder(entry);
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
    if (result.length > max)
      throw new Error(`最多只能选择 ${max} 个负责文件夹`);
  }
  return result;
}

/** Return the effective responsible folders for a folder assistant (empty for manager). */
export function agentFolders(
  agent: Pick<AgentRecord, "role" | "scope" | "folders"> | undefined,
): string[] {
  if (!agent || agentPolicy(agent).coordinator) return [];
  if (Array.isArray(agent.folders) && agent.folders.length)
    return [...agent.folders];
  if (agent.scope) return [agent.scope];
  return [];
}

/** Normalize a string or array ScopeBoundary into a list of non-empty folder paths. */
export function normalizeScopes(scope: ScopeBoundary): string[] {
  if (typeof scope === "string") return scope ? [scope] : [];
  return scope.filter(Boolean);
}

/** Whether the given ScopeBoundary restricts access to one or more folders.
 * An array boundary is always bounded (even if empty, which fails closed). */
export function hasScopeBoundary(scope: ScopeBoundary): boolean {
  return typeof scope === "string" ? Boolean(scope) : true;
}

/** Check whether a vault-relative file path falls inside the given scope boundary. */
export function inScope(file: string, scope: ScopeBoundary): boolean {
  if (typeof scope === "string") {
    if (!scope) return true;
    const lower = file.replace(/\\/g, "/").toLowerCase();
    const boundary = scope.toLowerCase();
    return lower === boundary || lower.startsWith(boundary + "/");
  }
  const scopes = scope.filter(Boolean);
  if (!scopes.length) return false;
  const lower = file.replace(/\\/g, "/").toLowerCase();
  return scopes.some((s) => {
    const boundary = s.toLowerCase();
    return lower === boundary || lower.startsWith(boundary + "/");
  });
}

/** Canonical persisted approval key. Single-folder agents remain a plain string for compatibility. */
export function scopeApprovalKey(
  scope: string,
  folders?: readonly string[],
): string {
  const list = folders?.length ? [...folders] : scope ? [scope] : [];
  if (!list.length) return "";
  return list.length === 1 ? list[0] : JSON.stringify(list);
}

/** Case-insensitive set equality check for two folder lists. */
export function sameFolderList(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const left = new Set(a.map((item) => item.toLowerCase()));
  const right = new Set(b.map((item) => item.toLowerCase()));
  if (left.size !== right.size) return false;
  for (const item of left) if (!right.has(item)) return false;
  return true;
}

/** Human-readable summary of an assistant's responsible folders. */
export function formatAgentScope(
  agent: Pick<AgentRecord, "role" | "scope" | "folders"> | undefined,
  maxVisible = 2,
): string {
  const folders = agentFolders(agent);
  if (!folders.length) return "";
  if (folders.length <= maxVisible) return folders.join("、");
  return `${folders.slice(0, maxVisible).join("、")} 等 ${folders.length} 个文件夹`;
}
