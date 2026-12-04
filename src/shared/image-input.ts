export interface MessageImageRef {
  id: string;
  mimeType: string;
  bytes: number;
  digest: string;
}
export interface ModelImage {
  type: "image";
  mimeType: string;
  data: string;
}
export const IMAGE_LIMIT = 8 * 1024 * 1024;
export function checkedImageRefs(value: unknown): MessageImageRef[] {
  if (!Array.isArray(value) || value.length > 4)
    throw Error("一次最多处理4张图片");
  return value.map((item) => {
    if (
      !item ||
      !/^[a-f0-9]{64}$/.test(item.id) ||
      !/^[a-f0-9]{64}$/.test(item.digest) ||
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
        item.mimeType,
      ) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 1 ||
      item.bytes > IMAGE_LIMIT
    )
      throw Error("图片记录无效或图片超过8 MiB");
    return {
      id: item.id,
      mimeType: item.mimeType,
      bytes: item.bytes,
      digest: item.digest,
    };
  });
}
