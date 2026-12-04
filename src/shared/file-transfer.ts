import { isContextFile } from "./file-context.ts";

export const TRANSFER_LIMIT = 25 * 1024 * 1024;
export const TRANSFER_CHUNK = 1024 * 1024;
const extensions = new Set([
  "md", "txt", "csv", "tsv", "json", "yaml", "yml", "canvas", "base", "html", "htm", "xml", "log", "rtf",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic",
  "zip", "7z", "rar", "tar", "gz", "mp3", "wav", "m4a", "ogg", "flac", "mp4", "mov", "webm",
]);
export function transferName(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 255 ||
      /[\\/\x00-\x1f<>:"|?*]/.test(value) || /^[.]/.test(value) || /[. ]$/.test(value) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) ||
      !extensions.has(value.split(".").pop()!.toLowerCase()))
    throw Error("文件名或格式不支持，请使用常见文档、图片、音视频或压缩文件");
  return value;
}
export const isTransferText = (name: string) => isContextFile(name) || /\.(html?|xml|log)$/i.test(name);
export interface ReceivedFileRef {
  id: string;
  name: string;
  bytes: number;
  digest: string;
}
export function checkedReceivedFile(value: unknown): ReceivedFileRef {
  const ref = value as ReceivedFileRef;
  if (!ref || !/^[a-f0-9]{64}$/.test(ref.id) || !/^[a-f0-9]{64}$/.test(ref.digest) ||
      !Number.isSafeInteger(ref.bytes) || ref.bytes < 0 || ref.bytes > TRANSFER_LIMIT)
    throw Error("文件引用无效");
  return { id: ref.id, name: transferName(ref.name), bytes: ref.bytes, digest: ref.digest };
}
