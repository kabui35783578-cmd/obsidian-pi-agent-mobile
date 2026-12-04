/** Text formats understood by the host. Binary attachments need a separate reader. */
export const CONTEXT_EXTENSIONS = new Set([
  "md",
  "canvas",
  "base",
  "txt",
  "json",
  "csv",
  "tsv",
  "yaml",
  "yml",
]);
export const contextExtension = (path: string) =>
  path.split(".").pop()?.toLowerCase() ?? "";
export const isContextFile = (path: string) =>
  CONTEXT_EXTENSIONS.has(contextExtension(path));
export const contextFileTitle = (path: string) => {
  const name = path.split("/").pop()!;
  return isContextFile(name) ? name.slice(0, name.lastIndexOf(".")) : name;
};
export const contextFileIcon = (path: string) =>
  contextExtension(path) === "canvas"
    ? "layout-dashboard"
    : contextExtension(path) === "base"
      ? "table-2"
      : "file-text";

export function renderFileContext(path: string, source: string) {
  const extension = contextExtension(path);
  if (!isContextFile(path)) throw Error("此文件格式暂不支持作为文字附件");
  let content = source;
  if (extension === "canvas") {
    // A newly created Obsidian Canvas may be an empty file until its first save.
    // Interpret only blank input as an empty board; malformed JSON is still an error.
    const data = source.trim() ? JSON.parse(source) : { nodes: [], edges: [] };
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      (data.nodes !== undefined && !Array.isArray(data.nodes)) ||
      (data.edges !== undefined && !Array.isArray(data.edges))
    )
      throw Error("Canvas 文件结构无效");
    content =
      "Canvas 白板：以下 JSON 包含卡片、分组、位置和连线。文件卡片和网页仅提供引用，未读取引用文件正文或访问网页。\n" +
      JSON.stringify(data, null, 2);
  } else if (extension === "base") {
    content =
      "Bases 视图配置（YAML，包含筛选、公式和视图定义，不等同于查询结果）：\n" +
      source;
  }
  const truncated = content.length > 80000;
  return {
    content:
      content.slice(0, 80000) +
      (truncated ? "\n[附件内容过长，已截断；不能将片段当作完整文件。]" : ""),
    truncated,
  };
}
