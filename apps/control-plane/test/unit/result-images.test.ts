import { describe, expect, it } from "vitest";
import { captureSourceFor, imageSize } from "../../src/modules/gateway/result-images.js";

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** RIFF/WEBP container with a VP8X chunk: canvas size is stored as width-1 and height-1, 24 bits little endian. */
function webpVp8x(width: number, height: number): Buffer {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0, "ascii");
  b.writeUInt32LE(22, 4);
  b.write("WEBPVP8X", 8, "ascii");
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  return b;
}

describe("imageSize", () => {
  it("reads width and height from a png header", () => {
    expect(imageSize("image/png", PNG_1X1)).toEqual({ width: 1, height: 1 });
  });
  it("reads the canvas size of an extended webp", () => {
    expect(imageSize("image/webp", webpVp8x(640, 360))).toEqual({ width: 640, height: 360 });
  });
  it("returns undefined for bytes that are not the declared image type", () => {
    expect(imageSize("image/png", Buffer.from("not an image"))).toBeUndefined();
    expect(imageSize("image/webp", PNG_1X1)).toBeUndefined();
  });
});

describe("captureSourceFor", () => {
  it("an MCP tool is 'mcp', any other tool is 'screenshot'", () => {
    expect(captureSourceFor({ kind: "mcp" })).toBe("mcp");
    expect(captureSourceFor({ kind: "resource" })).toBe("screenshot");
  });
});
