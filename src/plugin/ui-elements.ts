import { agentPolicy } from "../shared/agent-policy.ts";
import { App, TFile, setIcon } from "obsidian";
import type { AgentRecord, TaskChecklistItem } from "../shared/types.ts";

import { BUILTIN_AVATARS } from "../shared/assistant-presets.ts";
import { isBuiltinAvatarId } from "../shared/emotion-ball/index.ts";
import { renderAnimatedAvatar, type AvatarRenderOptions } from "./avatar-motion.ts";
export const DEFAULT_AVATARS = BUILTIN_AVATARS;
export function defaultAvatarId(agent: AgentRecord) {
  const configured = agent.avatar.replace(/^builtin:/, "");
  if (
    agent.avatar.startsWith("builtin:") &&
    isBuiltinAvatarId(configured)
  )
    return configured;
  if (agentPolicy(agent).coordinator) return "coordinator";
  if (/写作|文案|文章|创作/.test(agent.name)) return "writer";
  if (/阅读|读书|学习/.test(agent.name)) return "reader";
  if (/研究|调研|搜索|设计/.test(agent.name)) return "researcher";
  if (/整理|归档|项目|计划|管理/.test(agent.name)) return "organizer";
  const hash = [...agent.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return DEFAULT_AVATARS[1 + (hash % 5)].id;
}

export function iconButton(
  parent: HTMLElement,
  icon: string,
  label: string,
  action: (event: MouseEvent) => void,
  cls = "",
) {
  const button = parent.createEl("button", {
    cls: "pi-icon-button " + cls,
    attr: { type: "button", "aria-label": label },
  });
  setIcon(button, icon);
  button.addEventListener("click", action);
  return button;
}

export function renderAvatar(
  parent: HTMLElement,
  app: App,
  agent: AgentRecord,
  cls = "",
  builtinImages?: Readonly<Record<string, string>>,
  motionOpts?: AvatarRenderOptions,
) {
  const el = parent.createSpan({
    cls: "pi-agent-avatar " + cls,
    attr: { "aria-hidden": "true" },
  });
  const builtin =
    !agent.avatar ||
    ["✳", "🤖"].includes(agent.avatar) ||
    agent.avatar.startsWith("builtin:");
  const image = app.vault.getAbstractFileByPath(agent.avatar);
  if (builtin) {
    el.addClass("pi-avatar-art");
    if (renderAnimatedAvatar(el, defaultAvatarId(agent), agent.id, motionOpts)) return el;
    el.createEl("img", {
      attr: {
        src:
          builtinImages?.[defaultAvatarId(agent)] ??
          app.vault.adapter.getResourcePath(
            app.vault.configDir +
              "/plugins/pi-agent/assets/avatars/" +
              defaultAvatarId(agent) +
              ".svg",
          ),
        alt: "",
      },
    });
  } else if (
    image instanceof TFile &&
    /^(png|jpe?g|webp|gif|svg)$/i.test(image.extension)
  )
    el.createEl("img", {
      attr: { src: app.vault.getResourcePath(image), alt: "" },
    });
  else if (agent.avatar && !/[\\/]/.test(agent.avatar))
    el.setText(agent.avatar);
  else el.setText(agent.name.slice(0, 1));
  return el;
}

export { toolLabel } from "../shared/work-activity.ts";

/** Render active foreground checklist items compactly beneath the working indicator. */
export function renderWorkingChecklist(
  listEl: HTMLUListElement,
  items?: readonly TaskChecklistItem[],
) {
  if (!items?.length) {
    listEl.hidden = true;
    listEl.replaceChildren();
    return;
  }
  const doc = listEl.ownerDocument;
  const rows = items.map((item) => {
    const li = doc.createElement("li");
    li.className = `pi-working-checklist-item is-${item.status}`;
    const mark = doc.createElement("span");
    mark.className = "pi-working-checklist-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent =
      item.status === "completed" ? "✓" : item.status === "in_progress" ? "•" : "○";
    const text = doc.createElement("span");
    text.className = "pi-working-checklist-text";
    text.textContent = item.content;
    li.append(mark, text);
    return li;
  });
  listEl.replaceChildren(...rows);
  listEl.hidden = false;
}
