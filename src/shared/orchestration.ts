import { agentFolders } from "./agent-scopes.ts";
import type { AgentRecord } from "./types.ts";

/** Shared chat scheduling plus the directory-only note summary route. */
export interface OrchestrationSettings {
  notePipelineVersion: 1;
  noteAttentionVersion?: 2;
  enabled: boolean;
  concurrency: number;
  batchSize: number;
  debounceMs: number;
  subscriptionHours: number;
  vaultEnabled: boolean;
  monitorEnabled: boolean;
  watchFolders: string[];
}
export const DEFAULT_ORCHESTRATION: OrchestrationSettings = {
  notePipelineVersion: 1,
  enabled: false,
  concurrency: 2,
  batchSize: 5,
  debounceMs: 3000,
  subscriptionHours: 24,
  vaultEnabled: false,
  monitorEnabled: false,
  watchFolders: [],
};
export function normalFolder(value: string) {
  const path = value.trim().replace(/\\/g, "/").replace(/\/$/, "");
  if (
    !path ||
    path.startsWith("/") ||
    path.includes(":") ||
    path.includes("\0") ||
    path
      .split("/")
      .some((p) => !p || p === "." || p === ".." || p.startsWith("."))
  )
    throw Error("请选择知识库中的普通文件夹");
  return path;
}
export function normalWatchFolder(value: string) {
  return ["/", "."].includes(value.trim()) ? "/" : normalFolder(value);
}
export function orchestrationSettings(
  input?: Partial<OrchestrationSettings>,
): OrchestrationSettings {
  const integer = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
      ? v
      : fallback;
  const watchFolders = Array.isArray(input?.watchFolders)
    ? [
        ...new Set(
          input.watchFolders.slice(0, 100).flatMap((v) => {
            try {
              return typeof v === "string" ? [normalWatchFolder(v)] : [];
            } catch {
              return [];
            }
          }),
        ),
      ]
    : [];
  const summary = input?.noteAttentionVersion === 2;
  return {
    notePipelineVersion: 1,
    ...(summary ? { noteAttentionVersion: 2 as const } : {}),
    enabled: input?.enabled === true || (summary && watchFolders.length > 0),
    concurrency: integer(input?.concurrency, 2, 1, 8),
    batchSize: integer(input?.batchSize, 5, 1, 20),
    debounceMs: integer(input?.debounceMs, 3000, 0, 10000),
    subscriptionHours: integer(input?.subscriptionHours, 24, 1, 168),
    vaultEnabled: summary
      ? watchFolders.length > 0
      : input?.vaultEnabled === true,
    monitorEnabled: summary
      ? watchFolders.length > 0
      : input?.monitorEnabled === true,
    watchFolders,
  };
}
export function summaryAttentionSettings(
  input: Partial<OrchestrationSettings> | undefined,
  watchFolders: string[],
): OrchestrationSettings {
  const selected = orchestrationSettings({ watchFolders }).watchFolders.filter(
    (folder, _, all) =>
      folder === "/" ||
      !all.some(
        (parent) =>
          parent !== "/" &&
          folder.toLowerCase().startsWith(parent.toLowerCase() + "/"),
      ),
  );
  return orchestrationSettings({
    ...input,
    noteAttentionVersion: 2,
    watchFolders: selected,
  });
}
/** Old keys are consumed once here and are never emitted or kept as hidden switches. */
export function migrateNoteAttention(
  input: Partial<OrchestrationSettings> | undefined,
  agents: AgentRecord[],
) {
  const old = (input ?? {}) as Partial<OrchestrationSettings> &
    Record<string, unknown>;
  const settings = orchestrationSettings(input);
  let folders = settings.watchFolders;
  if (old.noteAttentionVersion !== 2) {
    if (old.monitorEnabled !== undefined)
      folders = old.monitorEnabled === true ? folders : [];
    else if (
      old.notePipelineVersion !== undefined ||
      !settings.enabled ||
      !settings.vaultEnabled ||
      !(old.vaultPolicy || old.proactivePolicy)
    )
      folders = [];
    else if (!folders.length)
      folders = [
        ...(Array.isArray(old.managerFolders)
          ? old.managerFolders.filter((p): p is string => typeof p === "string")
          : []),
        ...(old.watchAssistantFolders !== false
          ? agents
              .filter((a) => a.role === "folder" && !a.paused)
              .flatMap((a) => agentFolders(a))
          : []),
      ];
  }
  return summaryAttentionSettings(settings, folders);
}

export type TriggerSource =
  | "weixin"
  | "mobile"
  | "desktop"
  | "schedule"
  | "vault"
  | "watchdog";
export interface Trigger {
  id: string;
  source: TriggerSource;
  threadKey: string;
  actor: "owner" | "agent" | "system";
  receivedAt: string;
  summary: string;
  payloadRef?: string;
  related?: string[];
}
export interface ExecutionLink {
  jobId: string;
  threadKey: string;
  parentConversationId: string;
  parentAgentId: string;
  kind: "folder" | "temporary";
  handedBack?: boolean;
  scope?: string;
  agentPath?: string;
}
