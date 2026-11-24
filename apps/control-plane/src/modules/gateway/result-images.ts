import type { CaptureSource } from "@nexus/contracts";

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** Width and height from the header of a PNG or WebP (VP8, VP8L, VP8X). Undefined when the bytes are not that image type. */
export function imageSize(mediaType: "image/png" | "image/webp", data: Buffer): ImageSize | undefined {
  if (mediaType === "image/png") {
    if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.toString("ascii", 12, 16) !== "IHDR") return undefined;
    return positive(data.readUInt32BE(16), data.readUInt32BE(20));
  }
  if (data.length < 30 || data.toString("ascii", 0, 4) !== "RIFF" || data.toString("ascii", 8, 12) !== "WEBP") return undefined;
  const chunk = data.toString("ascii", 12, 16);
  if (chunk === "VP8X") return positive(data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1);
  if (chunk === "VP8L") {
    const bits = data.readUInt32LE(21);
    return positive((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8 ") return positive(data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff);
  return undefined;
}

const positive = (width: number, height: number): ImageSize | undefined => (width > 0 && height > 0 ? { width, height } : undefined);

/** The `source` of an image that came back in a tool result: MCP tools are 'mcp'; resource tools (browser, desktop) are 'screenshot'. */
export function captureSourceFor(tool: { readonly kind: string }): CaptureSource {
  return tool.kind === "mcp" ? "mcp" : "screenshot";
}
