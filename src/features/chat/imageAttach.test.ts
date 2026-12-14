import { describe, expect, it } from "vitest";
import { dataUrlBytes, outputFormat, targetSize } from "@/features/chat/imageAttach";

describe("targetSize", () => {
  it("leaves an image under the cap unchanged", () => {
    expect(targetSize(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("scales the longest side down to 1568, keeping the aspect ratio", () => {
    expect(targetSize(3136, 1568)).toEqual({ width: 1568, height: 784 });
    expect(targetSize(1568, 3136)).toEqual({ width: 784, height: 1568 });
  });
});

describe("outputFormat", () => {
  it("keeps a small transparent PNG as PNG", () => {
    expect(outputFormat(true, 100_000)).toEqual({ mime: "image/png" });
  });

  it("re-encodes a large PNG or any non-PNG as JPEG quality 0.85", () => {
    expect(outputFormat(true, 400_000)).toEqual({ mime: "image/jpeg", quality: 0.85 });
    expect(outputFormat(false, 100)).toEqual({ mime: "image/jpeg", quality: 0.85 });
  });
});

describe("dataUrlBytes", () => {
  it("estimates the decoded byte size from the base64 payload", () => {
    const dataUrl = `data:image/jpeg;base64,${"A".repeat(400)}`;
    expect(dataUrlBytes(dataUrl)).toBe(300);
  });
});
