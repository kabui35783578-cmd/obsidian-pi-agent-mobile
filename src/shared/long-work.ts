export const ROUND_TOOL_LIMIT = 60;
export const FOREGROUND_TOOL_LIMIT = 200;
export const FOREGROUND_STOP_HOOK_MAX = 1;
export const ROUND_TIME_MS = 15 * 60_000;
export const WORK_BATCH_ROUNDS = 5;
export const WORK_CHECKPOINT = "save_task_progress";

export interface WorkCheckpoint {
  progress: string;
  result: string;
  next?: string;
  reviewOnly?: true;
  verifyOnly?: true;
  review?: string;
  accepted?: { requirement: string; evidence: string }[];
}

export interface WorkPhase {
  automatic?: boolean;
  round: number;
  limit: number;
  plan?: string;
  checkpoint?: WorkCheckpoint;
  savedRound?: number;
  autoExtended?: true;
  deliverInChat?: true;
  reviewRetryUsed?: true;
  verifyRetryUsed?: true;
  guidancePending?: true;
  unreconciled?: { name: string; targetPath?: string }[];
  effect?: boolean;
  review?: string;
  userInput?: string;
}

export interface LongWorkView {
  id: string;
  state:
    | "queued"
    | "running"
    | "paused"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  checkpoint?: WorkCheckpoint;
  review?: string;
  plan?: string;
  resultInChat?: boolean;
}

export const resumableWork = (state: LongWorkView["state"]) =>
  state === "paused" || state === "interrupted";

export function workPauseQuestion(reason?: string, review = false) {
  const issue = reason ? " " + reason : "";
  const continueReply = review ? "「继续：加上你核对的结果」" : "「继续」";
  return "任务已暂停。" + issue + "\n\n你想继续还是停止？回复" + continueReply + "或「停止」。";
}

export const WORK_STATE_LABEL: Record<LongWorkView["state"], string> = {
  queued: "待执行",
  running: "正在执行",
  paused: "已暂停",
  interrupted: "已中断",
  completed: "已交付",
  failed: "失败",
  cancelled: "已停止",
};
