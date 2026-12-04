import type { AgentPermissions } from "./permissions.ts";
export type { AgentPermissions } from "./permissions.ts";
export interface AgentDefinition {
  /** Present only while this new assistant is learning its role in ordinary chat. */
  onboarding?: true;
  schemaVersion: 1;
  id: string;
  role: "manager" | "folder";
  /** Responsible vault folders for a folder assistant; omitted on legacy single-folder agents. */
  folders?: string[];
  knowledgeSource?: "folder" | "graph";
  builtinKind?: import("./builtin-assistants.ts").BuiltinAssistantKind;
  companionEnabled?: boolean;
  name: string;
  avatar: string;
  description: string;
  prompt: string;
  legacyPromptMigration?: string;
  model: string;
  skills: string[];
  builtinSkills?: boolean;
  mcpTools: string[];
}
export interface AgentRecord extends AgentDefinition {
  path: string;
  scope: string;
  paused?: string;
  builtinDisabled?: true;
}
export interface ApiProviderConfig {
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  models: string[];
}
export interface McpOAuthSettingsConfig {
  enabled: boolean;
  clientId?: string;
  scope?: string;
  callbackPort?: number;
  authServerMetadataUrl?: string;
}

export interface McpOAuthStatus {
  serverId: string;
  enabled: boolean;
  state: "authorized" | "reauth_required" | "not_authorized" | "authorizing";
  expiresAt?: number;
  hasRefreshToken?: boolean;
  detail: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  purpose?: string;
  capabilities?: string;
  /** Legacy metadata, retained for config compatibility; not sent to the model. */
  target?: string;
  targetVault?: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  secretHeadersId?: string;
  oauth?: McpOAuthSettingsConfig;
  access: "manager-only" | "non-filesystem" | "scoped";
  scope?: string;
}
export interface PluginSettings {
  setupDismissed?: boolean;
  setupBotCustomized?: true;
  enabledBuiltinAssistants?: Partial<Record<"schedule" | "graph", boolean>>;
  hideMemoryFolder?: boolean;
  orchestration?: Partial<import("./orchestration.ts").OrchestrationSettings>;
  agentPrompts?: Record<string, string>;
  systemPrompts?: import("./prompts.ts").SystemPrompts;
  mobileRemote: {
    enabled: boolean;
    port: number;
    relayEnabled?: boolean;
    relayUrl?: string;
  };
  agentPermissions: Record<string, AgentPermissions>;
  defaultPermissionPreset?: "organize" | "full";
  defaultThinkingLevel?: Conversation["thinkingLevel"];
  model: string;
  /** Source used to interpret overrides written before model connections. */
  modelSource: "subscription" | "api" | "codebuddy";
  /** API selections that were eligible under the old source, captured before edits. */
  legacyApiModels?: string[];
  codebuddyConnected?: boolean;
  codebuddyCliPath?: string;
  skillDirectories: string[];
  apiProviders: ApiProviderConfig[];
  mcpServers: McpServerConfig[];
  weixinEnabled: boolean;
  scopeApprovals: Record<string, string>;
  agentLocations: Record<string, string>;
  contactsOnStartup: boolean;
  artifactPanelTiming?: "start" | "complete";
}
export type ModelConnectionSettings = Pick<PluginSettings,
  "model" | "modelSource" | "legacyApiModels" | "apiProviders" | "codebuddyConnected" | "codebuddyCliPath"
>;
export const DEFAULT_SETTINGS: PluginSettings = {
  mobileRemote: { enabled: false, port: 31759 },
  agentPermissions: {},
  model: "",
  modelSource: "subscription",
  skillDirectories: [],
  apiProviders: [],
  mcpServers: [],
  weixinEnabled: false,
  scopeApprovals: {},
  agentLocations: {},
  contactsOnStartup: true,
};
export interface ChatMessage {
  mobileOperationId?: string;
  workResultId?: string;
  workQuestionId?: string;
  reminderRunId?: string;
  reasoning?: ReasoningTrace;
  kind?: "command" | "delegation" | "progress" | "trigger";
  summary?: string;
  role: "user" | "assistant" | "system";
  text: string;
  at: string;
  origin?: Conversation["source"];
  selection?: import("./note-context.ts").NoteSelection;
  localAttachmentName?: string;
  receivedFile?: import("./file-transfer.ts").ReceivedFileRef;
  imageCount?: number;
  imageRefs?: import("./image-input.ts").MessageImageRef[];
  artifactRefs?: import("./artifacts.ts").ArtifactRef[];
}
export interface DelegationRecord {
  longWork?: import("./long-work.ts").LongWorkView;
  messageCount?: number;
  summary?: string;
  conversationId: string;
  parentConversationId: string;
  messageIndex: number;
  fromAgentId: string;
  toAgentId: string;
  task: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  progress?: string;
  stage?: string;
  result?: string;
  error?: string;
  outcome?: RunOutcome;
  updatedAt: string;
}
/** Evidence of a single local operation, not proof of the user's entire goal. */
export interface VerifiedChange {
  operationId: string;
  path: string;
  kind: "file-content" | "file-absent";
  created?: true;
  version: string;
}
export interface RunOutcome {
  taskId: string;
  execution: "running" | "finished" | "failed" | "cancelled" | "interrupted";
  verification: "not-verified" | "needs-review";
  toolCalls: number;
  failedTools: {
    name: string;
    toolCallId: string;
    detail?: string;
    notStarted?: true;
    targetPath?: string;
    reconciled?: true;
  }[];
  verifiedChanges: VerifiedChange[];
  progressReceipt?: string;
  deliveryAcceptance?: import("./long-work.ts").WorkCheckpoint["accepted"];
}
export interface ToolEvent {
  name: string;
  status: "running" | "completed" | "failed";
  detail?: string;
  taskId: string;
  toolCallId?: string;
  messageIndex?: number;
}
export interface Conversation {
  messageOffset?: number;
  totalMessages?: number;
  artifactCards?: import("./mobile-artifacts.ts").MobileArtifactSummary[];
  /** An explicitly delegated Markdown task; never grants extra permissions. */
  noteTaskId?: string;
  delegationContext?: { ownerRequest: string; reference?: string };
  /** Dedicated note analysis/result preparation, excluded from ordinary chat lists. */
  background?: boolean;
  execution?: import("./orchestration.ts").ExecutionLink;
  eventThreadKey?: string;
  /** Active provider-supplied reasoning, separate from the visible answer. */
  reasoning?: ReasoningTrace;
  /** Transient run feedback; never an assistant reply or a completion claim. */
  progress?: RunProgress;
  performance?: {
    preparationMs?: number;
    firstEventMs?: number;
    firstTextMs?: number;
    firstResponseMs?: number;
    totalMs?: number;
    inputChars?: number;
    systemPromptChars?: number;
  };
  id: string;
  agentId: string;
  source: "desktop" | "weixin" | "delegation" | "mobile";
  title: string;
  updatedAt: string;
  messages: ChatMessage[];
  events: ToolEvent[];
  status: "idle" | "running" | "failed" | "cancelled";
  outcome?: RunOutcome;
  piSessionFile?: string;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
    model: string;
  };
  tokenUsage?: import("./token-usage.ts").ConversationTokenUsage;
  /** Per-conversation overrides; absent means follow the agent/global setting. */
  modelOverride?: string;
  thinkingLevel?:
    | "off"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";
  delegations?: DelegationRecord[];
  parent?: { conversationId: string; agentId: string; messageIndex: number };
  archive?: { path: string; at: string };
  reminderId?: string;
  scheduledTaskId?: string;
  scheduledRunId?: string;
  artifacts?: import("./artifacts.ts").ArtifactRecord[];
}
export interface TaskChecklistItem {
  content: string;
  status: "pending" | "in_progress" | "completed";
}
export interface RunProgress {
  taskId: string;
  canGuide?: boolean;
  phase:
    | "preparing"
    | "connecting"
    | "waiting"
    | "thinking"
    | "responding"
    | "tool";
  startedAt: number;
  updatedAt: number;
  toolName?: string;
  checklist?: TaskChecklistItem[];
}
export interface ReasoningTrace {
  taskId: string;
  text: string;
  startedAt: number;
  finishedAt?: number;
  interrupted?: boolean;
}
export type ConversationSummary = Omit<
  Conversation,
  "messages" | "events" | "delegations" | "reasoning" | "delegationContext" | "artifacts"
> & {
  messageCount: number;
  preview: string;
};
export interface ConversationSearchHit extends ConversationSummary {
  snippet?: string;
  matchedIn?: "title" | "content";
}
export interface ConnectionStatus {
  login: boolean;
  planPermission: boolean;
  verified: boolean;
  detail: string;
}
export interface VaultToolArgs {
  offset?: number;
  indexVersion?: string;
  lineOffset?: number;
  mode?: "path" | "content" | "both";
  match?: "and" | "or";
  maxMatchesPerFile?: number;
  date?: string;
  status?: "open" | "done" | "all";
  category?: "work" | "all";
  path?: string;
  query?: string;
  content?: string;
  expectedVersion?: string;
  destination?: string;
  limit?: number;
}
export interface VaultToolCall {
  capability: string;
  name: string;
  args: VaultToolArgs;
}
export interface JournalEntry {
  id: string;
  at: string;
  agentId: string;
  taskId: string;
  operation: "create" | "write" | "rename" | "trash" | "restore";
  path: string;
  destination?: string;
  before: string | null;
  after: string | null;
  beforeVersion: string;
  afterVersion: string;
  status: "pending" | "applied" | "failed";
  error?: string;
}
export interface RunnerInit {
  vaultRoot?: string;
  dataDir: string;
  vaultId: string;
  agents: AgentRecord[];
  retainedAgentIds?: string[];
  settings: PluginSettings;
  interactiveApproval?: boolean;
}
export const VIEW_TYPE = "pi-agent-chat";
export const isoNow = () => new Date().toISOString();
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
