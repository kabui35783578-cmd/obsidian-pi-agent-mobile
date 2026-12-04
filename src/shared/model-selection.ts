import type { AgentRecord, PluginSettings } from "./types.ts";

type ModelSettings = Pick<PluginSettings, "modelSource" | "apiProviders" | "legacyApiModels">;
const connectionPrefix = "connection:";
export const subscriptionConnectionId = "chatgpt-subscription";
export const codebuddyConnectionId = "codebuddy";

export function connectionModelId(connectionId: string, modelId: string) {
  return connectionPrefix + connectionId + "/" + modelId;
}

export function parseConnectionModel(id: string) {
  if (!id.startsWith(connectionPrefix)) return undefined;
  const slash = id.indexOf("/", connectionPrefix.length);
  if (slash <= connectionPrefix.length || slash === id.length - 1) return undefined;
  return { connectionId: id.slice(connectionPrefix.length, slash), modelId: id.slice(slash + 1) };
}

export function modelSourceFor(id: string): PluginSettings["modelSource"] {
  const ref = parseConnectionModel(id);
  if (ref?.connectionId === subscriptionConnectionId) return "subscription";
  if (ref?.connectionId === codebuddyConnectionId || id.startsWith("codebuddy/")) return "codebuddy";
  return id.includes("/") ? "api" : "subscription";
}

export function modelSelectionLabel(id: string, providers: PluginSettings["apiProviders"]) {
  const ref = parseConnectionModel(id);
  if (!ref) return id;
  const name = ref.connectionId === subscriptionConnectionId ? "ChatGPT"
    : ref.connectionId === codebuddyConnectionId ? "CodeBuddy"
    : providers.find((provider) => provider.id === ref.connectionId)?.name ?? ref.connectionId;
  return name + " / " + ref.modelId;
}

export function canonicalModelId(legacy: string) {
  if (!legacy || legacy === "inherit" || parseConnectionModel(legacy)) return legacy;
  const slash = legacy.indexOf("/");
  return slash < 0
    ? connectionModelId(subscriptionConnectionId, legacy)
    : connectionModelId(legacy.slice(0, slash), legacy.slice(slash + 1));
}

export function migrateModelConnections(settings: PluginSettings) {
  if (settings.legacyApiModels === undefined) {
    settings.legacyApiModels = settings.modelSource === "api"
      ? settings.apiProviders.flatMap((provider) => provider.models.map((id) => provider.id + "/" + id))
      : [];
  }
  settings.codebuddyConnected ??= settings.modelSource === "codebuddy" || Boolean(settings.codebuddyCliPath);
  settings.model = canonicalModelId(settings.model);
}

function explicitModel(model: string, settings: ModelSettings) {
  if (!model || model === "inherit") return undefined;
  // Keep explicit connections pinned, including when their catalog is unavailable.
  if (parseConnectionModel(model)) return model;
  if (model.startsWith(connectionPrefix)) return undefined;
  const slash = model.indexOf("/");
  const compatible = settings.modelSource === "codebuddy"
    ? model.startsWith("codebuddy/") && model.length > 10
    : settings.modelSource === "subscription"
      ? slash < 0
      : settings.legacyApiModels?.includes(model) ?? (
        slash > 0 && settings.apiProviders.some((provider) =>
          provider.id === model.slice(0, slash) && provider.models.includes(model.slice(slash + 1)),
        )
      );
  if (!compatible) return undefined;
  return settings.legacyApiModels === undefined ? model : canonicalModelId(model);
}

export function assistantModelSelection(model: string, settings: ModelSettings) {
  return explicitModel(model, settings) ?? "inherit";
}

export function resolveAgentModel(
  agent: Pick<AgentRecord, "model">,
  settings: Pick<PluginSettings, "model"> & ModelSettings,
) {
  return explicitModel(agent.model, settings) ?? settings.model;
}

export type ModelOrigin = "conversation" | "agent" | "global" | "unset";

export function resolveConversationModelOrigin(
  override: string | undefined,
  agent: Pick<AgentRecord, "model">,
  settings: Pick<PluginSettings, "model"> & ModelSettings,
): ModelOrigin {
  if (explicitModel(override ?? "", settings)) return "conversation";
  if (explicitModel(agent.model, settings)) return "agent";
  if (settings.model) return "global";
  return "unset";
}

export function resolveConversationModel(
  override: string | undefined,
  agent: Pick<AgentRecord, "model">,
  settings: Pick<PluginSettings, "model"> & ModelSettings,
) {
  return explicitModel(override ?? "", settings) ?? resolveAgentModel(agent, settings);
}
