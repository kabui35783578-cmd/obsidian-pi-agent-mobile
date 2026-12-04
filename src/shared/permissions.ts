import { agentPolicy } from "./agent-policy.ts";
import type { AgentRecord, PluginSettings } from "./types.ts";
import { normalizeReadSource, type ReadSource } from "./read-sources.ts";
export interface AgentPermissions {
  files: "folder" | "vault" | "computer";
  read: boolean;
  write: boolean;
  delete: boolean;
  commands: boolean;
  skills: boolean;
  mcp: boolean;
  delegate: boolean;
  autoApprove?: boolean;
  projectGrants?: true;
  extraReadEnabled?: boolean;
  extraReadSources?: ReadSource[];
}
export type PermissionPreset = "readonly" | "organize" | "full" | "custom";

export function permissionsForPreset(
  preset: Exclude<PermissionPreset, "custom">,
  role: AgentRecord["role"],
): AgentPermissions {
  const identity = agentPolicy({ role });
  if (preset === "readonly") {
    return {
      files: identity.coordinator ? "vault" : "folder",
      read: true,
      write: false,
      delete: false,
      commands: false,
      skills: true,
      mcp: false,
      delegate: identity.permissions.delegate,
      extraReadEnabled: false,
      extraReadSources: [],
    };
  }
  if (preset === "organize") {
    return {
      files: identity.coordinator ? "vault" : "folder",
      read: true,
      write: true,
      delete: false,
      commands: false,
      skills: true,
      mcp: true,
      delegate: identity.permissions.delegate,
      extraReadEnabled: false,
      extraReadSources: [],
    };
  }
  return {
    files: "computer",
    read: true,
    write: true,
    delete: true,
    commands: true,
    skills: true,
    mcp: true,
    delegate: identity.permissions.delegate,
    extraReadEnabled: false,
    extraReadSources: [],
  };
}

export function presetForPermissions(
  p: AgentPermissions,
  agent: Pick<AgentRecord, "role">,
): PermissionPreset {
  if (activeReadSources(p).length > 0) return "custom";
  for (const preset of ["readonly", "organize", "full"] as const) {
    const target = permissionsForPreset(preset, agent.role);
    if (
      p.files === target.files &&
      p.read === target.read &&
      p.write === target.write &&
      p.delete === target.delete &&
      p.commands === target.commands &&
      p.skills === target.skills &&
      p.mcp === target.mcp &&
      p.delegate === target.delegate
    )
      return preset;
  }
  return "custom";
}

export function defaultPermissions(
  role: AgentRecord["role"],
  preset?: "organize" | "full",
): AgentPermissions {
  if (preset === "organize") return permissionsForPreset("organize", role);
  const identity = agentPolicy({ role });
  return {
    files: identity.defaultFiles,
    ...identity.permissions,
    extraReadEnabled: false,
    extraReadSources: [],
  };
}
export function permissionsFor(
  agent: AgentRecord,
  settings: Pick<PluginSettings, "agentPermissions"> &
    Partial<Pick<PluginSettings, "defaultPermissionPreset">>,
  includeOnboardingRestriction = true,
): AgentPermissions {
  const identity = agentPolicy(agent);
  const configured = settings.agentPermissions?.[agent.id];
  const defaults = defaultPermissions(
    agent.role,
    !configured &&
      settings.defaultPermissionPreset === "organize" &&
      !identity.coordinator
      ? "organize"
      : undefined,
  );
  const value = { ...defaults };
  if (configured && typeof configured === "object") {
    if (["folder", "vault", "computer"].includes(configured.files))
      value.files = configured.files;
    for (const key of [
      "read",
      "write",
      "delete",
      "commands",
      "skills",
      "mcp",
      "delegate",
    ] as const)
      if (typeof configured[key] === "boolean")
        value[key] = configured[key];
    if (typeof configured.autoApprove === "boolean")
      value.autoApprove = configured.autoApprove;
  }
  // Apply the same role ceiling used by tool eligibility and permission controls.
  if (!(identity.fileScopes as readonly string[]).includes(value.files))
    value.files = identity.fileScopes[0];
  for (const key of Object.keys(identity.permissions) as Array<
    keyof typeof identity.permissions
  >)
    if (!identity.permissions[key]) value[key] = false;
  if (!identity.coordinator) {
    if (configured?.projectGrants === true) value.projectGrants = true;
    value.extraReadEnabled = configured?.extraReadEnabled === true;
    value.extraReadSources = [];
    for (const source of (Array.isArray(configured?.extraReadSources)
      ? configured.extraReadSources
      : []
    ).slice(0, 100)) {
      try {
        const normalized = normalizeReadSource(source);
        if (
          !value.extraReadSources.some(
            (s) =>
              s.kind === normalized.kind &&
              s.path.toLowerCase() === normalized.path.toLowerCase(),
          )
        )
          value.extraReadSources.push(normalized);
      } catch {
        /* Invalid persisted grants never expand access. */
      }
    }
  }
  if (includeOnboardingRestriction && !identity.coordinator && agent.onboarding) {
    value.files = "folder";
    value.write = value.delete = value.mcp = false;
    value.extraReadEnabled = false;
  }
  if (
    value.files !== "computer" ||
    !value.read ||
    !value.write ||
    !value.delete
  )
    value.commands = false;
  return value;
}
export function activeReadSources(p: AgentPermissions) {
  return p.files === "folder" && p.read && p.extraReadEnabled ? (p.extraReadSources ?? []) : [];
}
export function checkFilePermission(p: AgentPermissions, operation: string) {
  const action = ["list", "search", "read", "tasks"].includes(operation)
    ? "read"
    : operation === "trash"
      ? "delete"
      : "write";
  if (!p[action])
    throw new Error(
      `此助手的${{ read: "读取", write: "写入", delete: "删除" }[action]}权限已关闭`,
    );
}
export function nativePermission(p: AgentPermissions, name: string) {
  if (p.files !== "computer")
    throw new Error("Pi 原生工具需要电脑文件访问权限");
  if (["bash", "powershell"].includes(name)) {
    if (!p.commands || !p.read || !p.write || !p.delete)
      throw new Error("此助手未获终端命令权限");
  } else if (["write", "edit", "mkdir"].includes(name)) {
    if (!p.write) throw new Error("此助手的写入权限已关闭");
    if (name === "edit" && !p.read) throw new Error("编辑文件需要读取权限");
  } else if (["read", "access", "ls", "find", "grep"].includes(name)) {
    if (!p.read) throw new Error("此助手的读取权限已关闭");
  } else throw new Error("未知 Pi 原生操作");
}
