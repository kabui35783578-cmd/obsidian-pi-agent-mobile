export interface CanvasData {
  nodes: Record<string, any>[];
  edges: Record<string, any>[];
  [key: string]: unknown;
}
export interface CanvasInput {
  path: string;
  nodes: Record<string, any>[];
  edges?: Record<string, any>[];
}
const object = (v: unknown): v is Record<string, any> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const geometry = (n: Record<string, any>) =>
  [n.x, n.y, n.width, n.height].every(Number.isFinite) &&
  n.width > 0 &&
  n.height > 0;

/** Preview data is incomplete input, never permission to write a file. */
export function canvasPreview(input: unknown): CanvasInput | undefined {
  if (
    !object(input) ||
    typeof input.path !== "string" ||
    !Array.isArray(input.nodes)
  )
    return;
  const nodes = input.nodes
    .filter(
      (n: unknown) =>
        object(n) &&
        typeof n.id === "string" &&
        n.id &&
        (n.type === undefined || ["text", "group"].includes(n.type)),
    )
    .map((n: Record<string, any>, index: number) => {
      const type = n.type ?? (typeof n.label === "string" ? "group" : "text");
      return {
        ...n,
        type,
        x: Number.isFinite(n.x) ? n.x : index * 420,
        y: Number.isFinite(n.y) ? n.y : 0,
        width: Number.isFinite(n.width) && n.width > 0 ? n.width : 360,
        height: Number.isFinite(n.height) && n.height > 0 ? n.height : 180,
        ...(type === "text"
          ? { text: typeof n.text === "string" ? n.text : "" }
          : {}),
      };
    });
  return {
    path: input.path,
    nodes,
    edges: Array.isArray(input.edges) ? input.edges : [],
  };
}

export function parseCanvas(source: string): CanvasData {
  const data = source.trim() ? JSON.parse(source) : {};
  if (
    !object(data) ||
    (data.nodes !== undefined && !Array.isArray(data.nodes)) ||
    (data.edges !== undefined && !Array.isArray(data.edges))
  )
    throw Error("白板 JSON 结构无效");
  return { ...data, nodes: data.nodes ?? [], edges: data.edges ?? [] };
}

/** Upsert by ID: unrelated nodes, edges and extension fields survive. */
export function mergeCanvas(
  base: CanvasData,
  input: CanvasInput,
  preview = false,
): CanvasData {
  if (!Array.isArray(input.nodes) || !Array.isArray(input.edges ?? []))
    throw Error("白板需要 nodes 和 edges 数组");
  if (input.nodes.length > 2000 || (input.edges?.length ?? 0) > 4000)
    throw Error("单次绘图数据过多，请分成多个绘图任务");
  const nodes = new Map(base.nodes.map((n) => [n.id, { ...n }]));
  const edges = new Map(base.edges.map((e) => [e.id, { ...e }]));
  const ids = new Set<string>();
  for (const node of input.nodes) {
    if (
      !object(node) ||
      typeof node.id !== "string" ||
      !node.id ||
      ids.has(node.id) ||
      !["text", "group"].includes(node.type) ||
      !geometry(node) ||
      (node.type === "text" && typeof node.text !== "string") ||
      [node.file, node.url, node.background].some((v) => v !== undefined)
    )
      throw Error("绘图节点无效：需要唯一 ID、完整尺寸和文本");
    ids.add(node.id);
    nodes.set(node.id, { ...nodes.get(node.id), ...node });
  }
  const edgeIds = new Set<string>();
  for (const edge of input.edges ?? []) {
    const valid =
      object(edge) &&
      typeof edge.id === "string" &&
      edge.id &&
      !edgeIds.has(edge.id) &&
      !nodes.has(edge.id) &&
      nodes.has(edge.fromNode) &&
      nodes.has(edge.toNode) &&
      [edge.fromSide, edge.toSide].every(
        (v) =>
          v === undefined || ["top", "right", "bottom", "left"].includes(v),
      );
    if (!valid) {
      if (preview) continue;
      throw Error("绘图连线无效：ID 重复或端点不存在");
    }
    edgeIds.add(edge.id);
    edges.set(edge.id, { ...edges.get(edge.id), ...edge });
  }
  if ([...nodes.keys()].some((id) => edges.has(id)))
    throw Error("节点与连线 ID 重复");
  return { ...base, nodes: [...nodes.values()], edges: [...edges.values()] };
}
