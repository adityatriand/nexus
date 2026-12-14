// Pure sizing/format math for pasted or dropped image attachments (no DOM/canvas, so it's unit-testable).
export const MAX_DIMENSION = 1568;
export const MAX_IMAGES = 4;
export const MAX_ENCODED_BYTES = 5 * 1024 * 1024;
const PNG_KEEP_BYTES = 300 * 1024;

export function targetSize(width: number, height: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= MAX_DIMENSION) return { width, height };
  const scale = MAX_DIMENSION / longest;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

// shortcut: PNG-ness (not real alpha-channel sniffing) decides transparency; upgrade if an opaque PNG needs re-encoding too
export function outputFormat(isPng: boolean, originalBytes: number): { mime: string; quality?: number } {
  if (isPng && originalBytes < PNG_KEEP_BYTES) return { mime: "image/png" };
  return { mime: "image/jpeg", quality: 0.85 };
}

// Rough base64 decoded size of a data URL, to check the 5 MB cap after encoding.
export function dataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Math.floor((base64.length * 3) / 4);
}
