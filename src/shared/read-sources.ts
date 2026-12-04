import { inScope, type ScopeBoundary } from "./agent-scopes.ts";

export interface ReadSource {
  path: string;
  kind: "file" | "folder";
}

/** Vault-relative paths only. An explicit file grant never includes descendants. */
export function normalizeReadSource(value: unknown): ReadSource {
  const source = value as ReadSource;
  if (
    !source ||
    !["file", "folder"].includes(source.kind) ||
    typeof source.path !== "string"
  )
    throw Error("请选择库内的目录或笔记");
  const path = source.path.replace(/\\/g, "/");
  if (
    !path ||
    /[\x00-\x1f<>:\"|?*]/.test(path) ||
    path
      .split("/")
      .some(
        (p) =>
          !p ||
          p.startsWith(".") ||
          /[. ]$/.test(p) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p),
      ) ||
    path.toLowerCase().endsWith(".agent")
  )
    throw Error("资料必须是库内普通目录或笔记，不能是根目录、配置或隐藏文件");
  return { path, kind: source.kind };
}

export function inReadScope(
  file: string,
  scope: ScopeBoundary,
  sources: ReadSource[] = [],
) {
  if (inScope(file, scope)) return true;
  const lower = file.replace(/\\/g, "/").toLowerCase();
  return sources.some(
    (s) =>
      lower === s.path.toLowerCase() ||
      (s.kind === "folder" && lower.startsWith(s.path.toLowerCase() + "/")),
  );
}
