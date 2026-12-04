/** Shared credential redaction for long-term memory. */
export function redactMemory(text: string) {
  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
      "[已隐藏密钥]",
    )
    .replace(/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{15,}/g, "[已隐藏密钥]")
    .replace(
      /^.*(?:password|passwd|api[_ -]?key|authorization|bearer|密码|密钥|口令)\s*[:=：].*$/gim,
      "[已隐藏凭据]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "[已隐藏凭据]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[已隐藏凭据]@")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim();
}
