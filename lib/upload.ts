// What every upload that gets read by the reader has in common: PDFs and photos, checked by
// their first bytes (not just the name or the type the browser claims), with one size limit.

export const READABLE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type ReadableType = (typeof READABLE_TYPES)[number];

/** For a file picker's "accept". */
export const READABLE_ACCEPT = READABLE_TYPES.join(",");
export const MAX_READABLE_BYTES = 9 * 1024 * 1024;

/** Do the first bytes match the type the file claims to be? */
export function looksLike(bytes: Buffer, type: ReadableType): boolean {
  const head = bytes.subarray(0, 12);
  if (type === "application/pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-";
  if (type === "image/jpeg") return head[0] === 0xff && head[1] === 0xd8;
  if (type === "image/png") return head.subarray(1, 4).toString("latin1") === "PNG";
  return head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
}

/**
 * The readable type of an upload, or null when it is not a PDF or photo we accept. Decided by the
 * file's first bytes only: phones often send no type, or the wrong one, for a file that is fine.
 */
export function readableType(_claimed: string, bytes: Buffer): ReadableType | null {
  return READABLE_TYPES.find((t) => looksLike(bytes, t)) ?? null;
}
