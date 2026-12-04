import type { AgentRecord } from "./types.ts";
import { isScheduleAgent } from "./builtin-assistants.ts";

type Identity = { role: string } & Partial<
  Pick<AgentRecord, "scope" | "builtinKind">
>;

const rolePolicies = {
  manager: {
    coordinator: true,
    promptKey: "manager",
    fileScopes: ["vault", "computer"],
    defaultFiles: "computer",
    permissions: {
      read: true,
      write: true,
      delete: true,
      commands: true,
      skills: true,
      mcp: true,
      delegate: true,
    },
  },
  folder: {
    coordinator: false,
    promptKey: "folder",
    fileScopes: ["folder", "vault", "computer"],
    defaultFiles: "computer",
    permissions: {
      read: true,
      write: true,
      delete: true,
      commands: true,
      skills: true,
      mcp: true,
      delegate: false,
    },
  },
} as const;

/** Identity eligibility and permission ceilings, never an execution grant.
 * Configured permissions and task restrictions must still be intersected by
 * permissionsFor/executionPolicy. Keep legacy persisted roles unchanged. */
export function agentPolicy(agent: Identity | undefined) {
  const role = agent?.role === "manager" ? "manager" : "folder";
  const policy = rolePolicies[role];
  return {
    ...policy,
    manageAllTasks: policy.coordinator || (!!agent && isScheduleAgent(agent)),
  };
}

/** Display/configuration may include paused entries; execution defaults to active. */
export function findCoordinator<T extends Identity & { paused?: string }>(
  agents: readonly T[],
  includePaused = false,
) {
  return agents.find(
    (agent) =>
      agentPolicy(agent).coordinator && (includePaused || !agent.paused),
  );
}

export function coordinatorFirst(a: Identity, b: Identity) {
  return (
    Number(agentPolicy(b).coordinator) - Number(agentPolicy(a).coordinator)
  );
}
