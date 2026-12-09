export type HighRiskCategory =
  | "delete"
  | "outside_write"
  | "command"
  | "external_write";

export type ApprovalDecision =
  | "allow_once"
  | "allow_session"
  | "allow_always"
  | "deny";

export interface ChatInteractionOption {
  id: string;
  label: string;
  description?: string;
}

export type ChatInteractionRequest =
  | {
      id: string;
      conversationId: string;
      rootConversationId?: string;
      agentId: string;
      rootAgentId?: string;
      agentName?: string;
      taskId: string;
      kind: "approval";
      category: HighRiskCategory;
      toolName: string;
      title: string;
      detail: string;
      reversible: boolean;
      canAutoApprove: boolean;
      canSessionAllow: boolean;
      grantMissingPermission?: {
        field: "delete" | "commands" | "files_computer";
        label: string;
      };
    }
  | {
      id: string;
      conversationId: string;
      rootConversationId?: string;
      agentId: string;
      rootAgentId?: string;
      agentName?: string;
      taskId: string;
      kind: "ask";
      title: string;
      question: string;
      options?: ChatInteractionOption[];
      allowFreeText?: boolean;
    }
  | {
      id: string;
      conversationId: string;
      rootConversationId?: string;
      agentId: string;
      rootAgentId?: string;
      agentName?: string;
      taskId: string;
      kind: "plan";
      title: string;
      approveLabel?: string;
      summary: string;
      steps: string[];
      files?: string[];
      risks?: string[];
    };

export type ChatInteractionReply =
  | { kind: "approval"; decision: ApprovalDecision }
  | { kind: "ask"; answer: string; selectedOptionId?: string }
  | { kind: "plan"; decision: "approve" | "revise" | "cancel"; note?: string };
