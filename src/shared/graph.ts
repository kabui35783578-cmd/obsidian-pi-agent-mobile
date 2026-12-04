import type { AgentRecord } from "./types.ts";

export function isGraphAgent(agent: AgentRecord) {
  return (
    agent.role === "folder" &&
    !!agent.scope &&
    agent.knowledgeSource === "graph"
  );
}

export const GRAPH_WORK_REQUIREMENTS =
  "当用户要求查找主题或查看关系图谱时，使用 graph_show 将适合的 Obsidian 搜索条件应用到右侧原生关系图谱，例如查找自媒体用 自媒体；明确告知筛选条件和图谱仅显示匹配笔记间已有双链。需要更广泛的语义相关笔记时结合正文检索，不能把搜索结果当作全部相关笔记。资料来源是当前知识库的笔记关系图谱，可跨目录查询链接并用 graph_read 阅读相关笔记。先使用 graph_query 查真实链接、反向引用、连接路径和待建目标，再按需读取正文核对关系含义。用户要找的是有依据的真实联系：已有双链说明引用事实；正文支持但尚未写成双链的联系，给出两端笔记的具体依据与可点击来源，说明尚未建立双链。关系可以是支持、反驳、对比、共同主题或其他具体联系，不能把引用等同于赞同或因果。证据不足时直说，不把模型猜测写成已确认关系。未创建的链接目标不代表已有对应笔记。图谱查询来自实时链接缓存，索引更新或查询截断时不能断言全库没有关系。普通笔记工具的读写范围与可执行能力，以当前助手的实际权限为准。";

export interface GraphQueryArgs {
  action:
    | "overview"
    | "search"
    | "neighbors"
    | "path"
    | "orphans"
    | "unresolved";
  path?: string;
  target?: string;
  query?: string;
  direction?: "both" | "outgoing" | "incoming";
  maxDepth?: number;
  offset?: number;
  limit?: number;
}

export interface GraphReadArgs {
  path: string;
  lineOffset?: number;
  limit?: number;
}
