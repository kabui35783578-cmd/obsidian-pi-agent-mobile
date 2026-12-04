export type ChatSendOutcome = "completed" | "cancelled" | "failed";

export type ModelCatalogState = "cold" | "fresh" | "expired" | "refreshing";

export type CodebuddyReuseReason = "no-session" | "isolated" | "model" | "reasoning" |
  "system-prompt" | "tools" | "tools-order" | "runtime-reference" | "history" |
  "saved-signature" | "resume-verification" | "binding-error";

export interface CodebuddyRunPerformance {
  mode: "warm" | "resumed" | "rebuilt";
  reasons: CodebuddyReuseReason[];
  signatureChanges?: { reason: CodebuddyReuseReason; previousChars: number; currentChars: number }[];
  recoveryChars: number;
  sessionDecisionMs?: number;
  coldConnectMs?: number;
  cliSubmitStartMs?: number;
  cliSubmitEndMs?: number;
  firstThinkingMs?: number;
  firstTextMs?: number;
}

export interface ChatSendPerformance {
  eventId: string;
  conversationId: string;
  origin?: "desktop" | "weixin" | "mobile";
  route?: "direct" | "orchestrated";
  modelSource?: "api" | "subscription" | "codebuddy";
  modelCatalog?: ModelCatalogState;
  attachments: { notes: number; images: number; local: boolean; selection: boolean };
  outcome: ChatSendOutcome;
  runnerTotalMs: number;
  desktopTimeline?: { receivedMs: number; submitStartMs?: number; submitEndMs?: number };
  admissionMs?: number;
  queueMs?: number;
  routingMs?: number;
  routeToLockMs?: number;
  lockWaitMs?: number;
  userMessageSaveMs?: number;
  modelSelectMs?: number;
  imagesMs?: number;
  capabilityMs?: number;
  memoryMs?: number;
  sdkLoadMs?: number;
  workspacePrepareMs?: number;
  toolsPrepareMs?: number;
  selectionVerifyMs?: number;
  systemPromptMs?: number;
  sessionCreateMs?: number;
  sessionBindExtensionsMs?: number;
  sessionLinkSaveMs?: number;
  skillLoadMs?: number;
  sessionHistoryMs?: number;
  mcpPrepareMs?: number;
  mcpFirstHandshakeMs?: number;
  mcpFirstHandshakeTransport?: "stdio" | "http";
  mcpFirstDiscoveryMs?: number;
  mcpFirstToolMs?: number;
  packageResolveMs?: number;
  resourceLoadMs?: number;
  toolCount?: number;
  systemPromptChars?: number;
  codebuddy?: CodebuddyRunPerformance;
  sessionContinuity?: "new" | "eligible" | "isolated";
  attachmentsMs?: number;
  preparationMs?: number;
  firstProviderCallMs?: number;
  firstResponseMs?: number;
  firstResponseKind?: "thinking" | "text" | "tool";
  firstTextMs?: number;
  replyIndex?: number;
  firstInputUsage?: { input: number; cacheRead: number; cacheWrite: number };
}
