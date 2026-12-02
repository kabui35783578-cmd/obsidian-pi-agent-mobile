import { setIcon } from "obsidian";
import type {
  ChatInteractionReply,
  ChatInteractionRequest,
} from "../shared/chat-interaction.ts";

export function renderInteractionCard(
  container: HTMLElement,
  request: ChatInteractionRequest,
  onResolve: (reply: ChatInteractionReply) => void,
): HTMLElement {
  const card = container.createDiv({
    cls: `pi-interaction-card is-${request.kind}`,
    attr: { "data-interaction-id": request.id },
  });

  let submitted = false;
  const finish = (reply: ChatInteractionReply) => {
    if (submitted) return;
    submitted = true;
    card.addClass("is-submitted");
    for (const btn of card.querySelectorAll<HTMLButtonElement>("button")) {
      btn.disabled = true;
    }
    for (const input of card.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")) {
      input.disabled = true;
    }
    onResolve(reply);
  };

  const head = card.createDiv({ cls: "pi-interaction-head" });
  const iconEl = head.createSpan({ cls: "pi-interaction-icon" });
  setIcon(
    iconEl,
    request.kind === "approval"
      ? "shield-alert"
      : request.kind === "plan"
        ? "list-checks"
        : "help-circle",
  );
  const heading = head.createDiv({ cls: "pi-interaction-heading" });
  const kindLabel =
    request.kind === "approval"
      ? request.grantMissingPermission
        ? "权限申请"
        : "高风险确认"
      : request.kind === "plan"
        ? "执行计划待确认"
        : "需要你决定";
  const bubbled = Boolean(
    request.rootConversationId &&
      request.rootConversationId !== request.conversationId &&
      request.agentName,
  );
  heading.createSpan({
    cls: "pi-interaction-kind",
    text: bubbled ? `${request.agentName} · ${kindLabel}` : kindLabel,
  });
  heading.createEl("h4", {
    cls: "pi-interaction-title",
    text: request.title,
  });

  if (request.kind === "approval") {
    if (request.detail) {
      card.createEl("pre", {
        cls: "pi-interaction-detail",
        text: request.detail,
      });
    }
    if (!request.reversible) {
      const warn = card.createDiv({ cls: "pi-interaction-note" });
      warn.setText("注意：终端命令、库外文件或外部工具修改不可通过「修改记录」自动撤回。");
    }
    if (request.grantMissingPermission) {
      const grantNote = card.createDiv({ cls: "pi-interaction-note" });
      grantNote.setText(`批准后将保存权限：${request.grantMissingPermission.label}`);
    }
    const actions = card.createDiv({ cls: "pi-interaction-actions" });
    if (request.grantMissingPermission) {
      const approveBtn = actions.createEl("button", {
        cls: "mod-cta",
        text: "允许并开启权限",
        attr: { type: "button" },
      });
      approveBtn.addEventListener("click", () =>
        finish({ kind: "approval", decision: "allow_always" }),
      );
      const denyBtn = actions.createEl("button", {
        text: "拒绝",
        attr: { type: "button" },
      });
      denyBtn.addEventListener("click", () =>
        finish({ kind: "approval", decision: "deny" }),
      );
      return card;
    }

    const onceBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: "允许这一次",
      attr: { type: "button" },
    });
    onceBtn.addEventListener("click", () =>
      finish({ kind: "approval", decision: "allow_once" }),
    );
    if (request.canSessionAllow) {
      const sessionBtn = actions.createEl("button", {
        text: "本会话放行",
        attr: { type: "button" },
      });
      sessionBtn.addEventListener("click", () =>
        finish({ kind: "approval", decision: "allow_session" }),
      );
    }
    if (request.canAutoApprove) {
      const alwaysBtn = actions.createEl("button", {
        text: "始终允许（直接执行到底）",
        attr: { type: "button" },
      });
      alwaysBtn.addEventListener("click", () =>
        finish({ kind: "approval", decision: "allow_always" }),
      );
    }
    const denyBtn = actions.createEl("button", {
      cls: "is-quiet",
      text: "拒绝",
      attr: { type: "button" },
    });
    denyBtn.addEventListener("click", () =>
      finish({ kind: "approval", decision: "deny" }),
    );
    return card;
  }

  if (request.kind === "ask") {
    card.createDiv({
      cls: "pi-interaction-body",
      text: request.question,
    });
    if (request.options?.length) {
      const optionsEl = card.createDiv({ cls: "pi-interaction-options" });
      for (const option of request.options) {
        const optionBtn = optionsEl.createEl("button", {
          cls: "pi-interaction-option",
          attr: { type: "button" },
        });
        optionBtn.createSpan({
          cls: "pi-interaction-option-label",
          text: option.label,
        });
        if (option.description) {
          optionBtn.createSpan({
            cls: "pi-interaction-option-desc",
            text: option.description,
          });
        }
        optionBtn.addEventListener("click", () =>
          finish({
            kind: "ask",
            answer: option.label,
            selectedOptionId: option.id,
          }),
        );
      }
    }
    if (request.allowFreeText !== false) {
      const replyRow = card.createDiv({ cls: "pi-interaction-reply" });
      const input = replyRow.createEl("input", {
        cls: "pi-interaction-input",
        attr: { type: "text", placeholder: "或输入你的回答…" },
      });
      const sendBtn = replyRow.createEl("button", {
        cls: "mod-cta",
        text: "发送回答",
        attr: { type: "button" },
      });
      const submitText = () => {
        const value = input.value.trim();
        if (!value) return;
        finish({ kind: "ask", answer: value });
      };
      sendBtn.addEventListener("click", submitText);
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          submitText();
        }
      });
    }
    return card;
  }

  // kind === "plan"
  if (request.summary) {
    card.createDiv({ cls: "pi-interaction-body", text: request.summary });
  }
  const stepsEl = card.createEl("ol", { cls: "pi-interaction-steps" });
  for (const step of request.steps) {
    stepsEl.createEl("li", { text: step });
  }
  if (request.files?.length) {
    const filesEl = card.createDiv({ cls: "pi-interaction-meta" });
    filesEl.createSpan({ cls: "pi-interaction-meta-label", text: "涉及文件：" });
    filesEl.createSpan({ text: request.files.join(" · ") });
  }
  if (request.risks?.length) {
    const risksEl = card.createDiv({ cls: "pi-interaction-note" });
    risksEl.setText("注意事项：" + request.risks.join("；"));
  }
  const reviseRow = card.createDiv({ cls: "pi-interaction-reply" });
  reviseRow.hidden = true;
  const reviseInput = reviseRow.createEl("input", {
    cls: "pi-interaction-input",
    attr: { type: "text", placeholder: "输入希望修改计划的意见…" },
  });
  const reviseSendBtn = reviseRow.createEl("button", {
    cls: "mod-cta",
    text: "发送修改意见",
    attr: { type: "button" },
  });
  const submitRevision = () => {
    const note = reviseInput.value.trim();
    if (!note) return;
    finish({ kind: "plan", decision: "revise", note });
  };
  reviseSendBtn.addEventListener("click", submitRevision);
  reviseInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      submitRevision();
    }
  });

  const actions = card.createDiv({ cls: "pi-interaction-actions" });
  const approveBtn = actions.createEl("button", {
    cls: "mod-cta",
    text: "批准并开始执行",
    attr: { type: "button" },
  });
  approveBtn.addEventListener("click", () =>
    finish({ kind: "plan", decision: "approve" }),
  );
  const reviseBtn = actions.createEl("button", {
    text: "修改计划",
    attr: { type: "button" },
  });
  reviseBtn.addEventListener("click", () => {
    reviseRow.hidden = !reviseRow.hidden;
    if (!reviseRow.hidden) reviseInput.focus();
  });
  const cancelBtn = actions.createEl("button", {
    cls: "is-quiet",
    text: "取消",
    attr: { type: "button" },
  });
  cancelBtn.addEventListener("click", () =>
    finish({ kind: "plan", decision: "cancel" }),
  );
  return card;
}
