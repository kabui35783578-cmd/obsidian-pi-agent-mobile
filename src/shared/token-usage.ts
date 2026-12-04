import {
  modelSourceFor,
  parseConnectionModel,
} from "./model-selection.ts";
import type { ApiProviderConfig } from "./types.ts";

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;
}

export interface TurnTokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  model: string;
  connectionId: string;
  connectionLabel: string;
  at: string;
}

export interface ConversationTokenUsage {
  lastTurn?: TurnTokenUsage;
  total: TokenCounts;
}

export interface ConnectionTokenUsageSummary {
  connectionId: string;
  label: string;
  today: TokenCounts;
  month: TokenCounts;
  total: TokenCounts;
}

export interface TokenUsageSummary {
  today: TokenCounts;
  month: TokenCounts;
  total: TokenCounts;
  byConnection: ConnectionTokenUsageSummary[];
  updatedAt?: string;
}

export function emptyTokenCounts(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0 };
}

export function addTokenCounts(
  target: TokenCounts,
  delta: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    turns?: number;
  },
): TokenCounts {
  return {
    input: target.input + delta.input,
    output: target.output + delta.output,
    cacheRead: target.cacheRead + delta.cacheRead,
    cacheWrite: target.cacheWrite + delta.cacheWrite,
    turns: target.turns + (delta.turns ?? 1),
  };
}

export function compactTokenNumber(value: number): string {
  const n = Math.max(0, Math.round(value));
  if (n < 1000) return String(n);
  return new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  })
    .format(n)
    .toLowerCase();
}

export function formatTokenCounts(
  counts: Pick<TokenCounts, "input" | "output" | "cacheRead" | "cacheWrite">,
): string {
  const parts = [
    `输入 ${compactTokenNumber(counts.input)}`,
    `输出 ${compactTokenNumber(counts.output)}`,
    `缓存读 ${compactTokenNumber(counts.cacheRead)}`,
  ];
  if (counts.cacheWrite > 0) {
    parts.push(`缓存写 ${compactTokenNumber(counts.cacheWrite)}`);
  }
  return parts.join(" · ");
}

export function resolveUsageConnection(
  modelId: string,
  apiProviders: Pick<ApiProviderConfig, "id" | "name">[] = [],
): { connectionId: string; label: string } {
  const source = modelSourceFor(modelId);
  if (source === "subscription") {
    return { connectionId: "subscription", label: "ChatGPT 订阅" };
  }
  if (source === "codebuddy") {
    return { connectionId: "codebuddy", label: "CodeBuddy CLI" };
  }
  const parsed = parseConnectionModel(modelId);
  if (parsed?.connectionId) {
    const provider = apiProviders.find((p) => p.id === parsed.connectionId);
    return {
      connectionId: `api:${parsed.connectionId}`,
      label: provider?.name || parsed.connectionId,
    };
  }
  return { connectionId: "other", label: "其他模型连接" };
}
