import type { App } from "obsidian";
import type { RemoteCredential } from "../shared/mobile-wire.ts";
import type { AgentRecord } from "../shared/types.ts";

type Pair = Pick<RemoteCredential, "hostId" | "deviceId">;
type Store = Pick<App, "loadLocalStorage" | "saveLocalStorage">;
const key = (pair: Pair) => "pi-agent-phone:" + pair.hostId + ":contacts-v1:" + pair.deviceId;

// A display-only snapshot. Never store host.describe, conversation previews or file paths.
function snapshot(agents: unknown[]) {
  return agents.slice(0, 250).flatMap(value => {
    if (!value || typeof value !== "object") return [];
    const { id, name, role, avatar, avatarBuiltinId } = value as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 256 || typeof name !== "string" || !name) return [];
    const builtin = typeof avatarBuiltinId === "string" ? "builtin:" + avatarBuiltinId : avatar;
    return [{
      id, name: name.slice(0, 100), role: role === "manager" ? "manager" as const : "folder" as const,
      avatar: typeof builtin === "string" && /^builtin:[a-zA-Z0-9_:-]{1,100}$/.test(builtin)
        ? builtin : name.slice(0, 1),
    }];
  });
}

export function readContacts(app: Store, pair?: Pair): AgentRecord[] {
  if (!pair) return [];
  try {
    const rows = app.loadLocalStorage(key(pair));
    if (!Array.isArray(rows)) return [];
    return snapshot(rows).map(row => ({
      ...row, schemaVersion: 1, path: "", scope: "", description: "", prompt: "",
      model: "", skills: [], mcpTools: [],
    }));
  } catch { return []; }
}

export function saveContacts(app: Store, pair: Pair | undefined, agents?: AgentRecord[]) {
  if (!pair) return;
  try {
    app.saveLocalStorage(key(pair), agents ? snapshot(agents) : null);
  } catch { /* Local storage may be unavailable. The live directory still works. */ }
}
