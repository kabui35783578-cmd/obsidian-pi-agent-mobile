import type { App } from "obsidian";

export const REMINDER_ACTION = "pi-agent-reminders";
export const SHORTCUT_NAME = "Obot提醒事项";
export const LIMIT = 20;
const KEY = "pi-agent-apple-reminders-v1";
const TIMEOUT = 180_000;
type Store = Pick<App, "loadLocalStorage" | "saveLocalStorage">;
type Pending = { nonce: string; expires: number };

// The final Text action is a marker followed by one title per line.
// A missing output must not be mistaken for a working shortcut with an empty list.
export function reminderTitles(result: unknown): string[] | undefined {
  if (typeof result !== "string" || result.length > 12_000) return;
  const [marker, ...lines] = result.replace(/\r\n?/g, "\n").split("\n");
  if (marker.trim() !== "OBOT") return;
  const titles = lines.map(line => line.trim()).filter(Boolean);
  if (titles.length > LIMIT) return;
  return titles;
}

export class ReminderBridge {
  private store: Store;
  private pending?: Pending;
  private timer?: ReturnType<typeof setTimeout>;
  private listeners = new Set<() => void>();
  verified = 0;
  titles?: string[];
  message = "";

  constructor(store: Store) {
    this.store = store;
    try {
      const saved = store.loadLocalStorage(KEY);
      if (Number.isSafeInteger(saved?.verified) && saved.verified > 0) this.verified = saved.verified;
      const wait = saved?.pending;
      if (typeof wait?.nonce === "string" && wait.nonce.length === 36 &&
          Number.isSafeInteger(wait.expires) && wait.expires > Date.now() && wait.expires <= Date.now() + TIMEOUT) {
        this.pending = { nonce: wait.nonce, expires: wait.expires };
        this.armTimeout();
      }
    } catch { /* Keep working in memory if device storage is unavailable. */ }
  }

  get waiting() { return Boolean(this.pending); }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private update(message = "") {
    this.message = message;
    // Never persist titles, callback URLs or shortcut error text.
    try {
      this.store.saveLocalStorage(KEY, this.verified || this.pending
        ? { verified: this.verified, pending: this.pending } : null);
    } catch { /* Only the current session will remember the connection. */ }
    for (const listener of this.listeners) listener();
  }

  private armTimeout() {
    clearTimeout(this.timer);
    if (!this.pending) return;
    this.timer = setTimeout(() => this.cancel("没有收到结果，请检查快捷指令后重试。"),
      Math.max(0, this.pending.expires - Date.now()));
  }

  start(vault: string) {
    if (this.pending) return;
    const nonce = crypto.randomUUID();
    const callback = (status: string) =>
      "obsidian://" + REMINDER_ACTION + "?vault=" + encodeURIComponent(vault) + "&nonce=" + nonce + "&status=" + status;
    const url = "shortcuts://x-callback-url/run-shortcut?name=" + encodeURIComponent(SHORTCUT_NAME) +
      ["success", "cancel", "error"].map(status => "&x-" + status + "=" + encodeURIComponent(callback(status))).join("");
    this.pending = { nonce, expires: Date.now() + TIMEOUT };
    this.armTimeout();
    this.update();
    return url;
  }

  receive(params: { nonce?: string; status?: string; result?: string }) {
    if (!this.pending || params.nonce !== this.pending.nonce) return false;
    if (Date.now() >= this.pending.expires) {
      this.cancel("这次请求已过期，请重试。");
      return false;
    }
    const titles = params.status === "success" ? reminderTitles(params.result) : undefined;
    if (titles) {
      this.titles = titles;
      this.verified = Date.now();
      this.cancel("");
    } else {
      this.cancel(params.status === "cancel" ? "已取消读取。" : params.status === "error"
        ? "未能读取，请检查快捷指令名称和提醒事项权限。"
        : "返回格式不对，请检查最后一步的 OBOT 和合并文本变量。");
    }
    return true;
  }

  cancel(message = "已停止等待。") {
    clearTimeout(this.timer);
    this.pending = undefined;
    this.update(message);
  }

  disconnect() {
    this.titles = undefined;
    this.verified = 0;
    this.cancel("");
  }

  dispose() {
    clearTimeout(this.timer);
    this.listeners.clear();
    this.titles = undefined;
  }
}
