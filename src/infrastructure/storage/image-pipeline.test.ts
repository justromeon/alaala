import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  detectImageFormat,
  processMemoryImage,
} from "./image-pipeline";

async function makeRasterImage(
  format: "jpeg" | "png" | "webp",
  width: number,
  height: number,
): Promise<Uint8Array> {
  const pipeline = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 220, g: 120, b: 80 },
    },
  });

  switch (format) {
    case "jpeg":
      return new Uint8Array(await pipeline.jpeg().toBuffer());
    case "png":
      return new Uint8Array(await pipeline.png().toBuffer());
    case "webp":
      return new Uint8Array(await pipeline.webp().toBuffer());
  }
}

describe("detectImageFormat", () => {
  it("identifies JPEG, PNG, and WebP solely by magic bytes", async () => {
    expect(detectImageFormat(await makeRasterImage("jpeg", 16, 16))).toBe("jpeg");
    expect(detectImageFormat(await makeRasterImage("png", 16, 16))).toBe("png");
    expect(detectImageFormat(await makeRasterImage("webp", 16, 16))).toBe("webp");
  });

  it("rejects empty, truncated, non-image, and unsupported format headers", async () => {
    const encoder = new TextEncoder();
    const gifBytes = new Uint8Array(
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30 } },
      })
        .gif()
        .toBuffer(),
    );
    const tiffBytes = new Uint8Array(
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30 } },
      })
        .tiff()
        .toBuffer(),
    );

    expect(detectImageFormat(new Uint8Array())).toBeUndefined();
    expect(detectImageFormat(new Uint8Array([0xff, 0xd8]))).toBeUndefined();
    expect(
      detectImageFormat(encoder.encode("<html><body>not an image</body></html>")),
    ).toBeUndefined();
    expect(
      detectImageFormat(encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    ).toBeUndefined();
    expect(detectImageFormat(encoder.encode("%PDF-1.7\n"))).toBeUndefined();
    expect(detectImageFormat(encoder.encode("RIFF\x24\x00\x00\x00WAVEfmt "))).toBeUndefined();
    expect(detectImageFormat(gifBytes)).toBeUndefined();
    expect(detectImageFormat(tiffBytes)).toBeUndefined();
  });
});

describe("processMemoryImage", () => {
  it("rejects payloads exceeding 5 MB before decoding", async () => {
    expect(MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_IMAGE_DIMENSION).toBe(1600);

    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);
    oversized.set([0xff, 0xd8, 0xff, 0xe0], 0);

    const result = await processMemoryImage(oversized);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "IMAGE_TOO_LARGE",
        maxBytes: MAX_IMAGE_BYTES,
      },
    });
  });

  it("rejects non-image payloads, unsupported formats, and forged magic headers", async () => {
    const encoder = new TextEncoder();
    const gifBytes = new Uint8Array(
      await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 100, g: 50, b: 25 } },
      })
        .gif()
        .toBuffer(),
    );
    const spoofedJpegHeader = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      ...encoder.encode("<script>alert(1)</script>"),
    ]);

    for (const payload of [
      new Uint8Array(),
      encoder.encode("<html>not a photo</html>"),
      encoder.encode(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      ),
      gifBytes,
      spoofedJpegHeader,
    ]) {
      const result = await processMemoryImage(payload);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("INVALID_IMAGE");
      }
    }
  });

  it("converts JPEG, PNG, and WebP inputs to WebP while preserving dimensions <= 1600px without upscaling", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const input = await makeRasterImage(format, 640, 480);
      const result = await processMemoryImage(input);

      expect(result.ok).toBe(true);
      if (!result.ok) continue;

      expect(result.value.contentType).toBe("image/webp");
      expect(result.value.byteLength).toBe(result.value.bytes.byteLength);
      expect(result.value.width).toBe(640);
      expect(result.value.height).toBe(480);
      expect(detectImageFormat(result.value.bytes)).toBe("webp");

      const outputMeta = await sharp(result.value.bytes).metadata();
      expect(outputMeta.format).toBe("webp");
      expect(outputMeta.width).toBe(640);
      expect(outputMeta.height).toBe(480);
    }
  });

  it("resizes landscape and portrait images so the longest edge is at most 1600px", async () => {
    const landscape = await makeRasterImage("jpeg", 2400, 1200);
    const landscapeResult = await processMemoryImage(landscape);
    expect(landscapeResult.ok).toBe(true);
    if (landscapeResult.ok) {
      expect(landscapeResult.value.width).toBe(1600);
      expect(landscapeResult.value.height).toBe(800);
    }

    const portrait = await makeRasterImage("png", 1000, 2000);
    const portraitResult = await processMemoryImage(portrait);
    expect(portraitResult.ok).toBe(true);
    if (portraitResult.ok) {
      expect(portraitResult.value.width).toBe(800);
      expect(portraitResult.value.height).toBe(1600);
    }
  });

  it("strips EXIF metadata including GPS tags while applying EXIF orientation", async () => {
    const jpegWithExifAndGps = new Uint8Array(
      await sharp({
        create: {
          width: 400,
          height: 200,
          channels: 3,
          background: { r: 60, g: 140, b: 200 },
        },
      })
        .jpeg()
        .withExif({
          IFD0: {
            Make: "AlaalaTestCamera",
            Model: "SecretModel9000",
          },
          IFD3: {
            GPSLatitudeRef: "N",
            GPSLatitude: "14/1 35/1 58/1",
            GPSLongitudeRef: "E",
            GPSLongitude: "120/1 59/1 3/1",
            GPSMapDatum: "WGS-84",
            GPSDateStamp: "2026:05:01",
          },
        })
        .withMetadata({ orientation: 6 })
        .toBuffer(),
    );

    // Verify our fixture actually embeds EXIF, GPS, and orientation before processing.
    const inputMeta = await sharp(jpegWithExifAndGps).metadata();
    expect(inputMeta.exif).toBeDefined();
    expect(inputMeta.orientation).toBe(6);
    expect(Buffer.from(jpegWithExifAndGps).includes("AlaalaTestCamera")).toBe(true);
    expect(Buffer.from(jpegWithExifAndGps).includes("WGS-84")).toBe(true);
    expect(Buffer.from(jpegWithExifAndGps).includes("2026:05:01")).toBe(true);

    const result = await processMemoryImage(jpegWithExifAndGps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const outputMeta = await sharp(result.value.bytes).metadata();
    expect(outputMeta.format).toBe("webp");
    expect(outputMeta.exif).toBeUndefined();
    expect(outputMeta.iptc).toBeUndefined();
    expect(outputMeta.xmp).toBeUndefined();
    expect(outputMeta.orientation).toBeUndefined();
    // Orientation 6 rotates 400x200 by 90 degrees CW -> 200x400.
    expect(outputMeta.width).toBe(200);
    expect(outputMeta.height).toBe(400);
    expect(Buffer.from(result.value.bytes).includes("AlaalaTestCamera")).toBe(false);
    expect(Buffer.from(result.value.bytes).includes("SecretModel9000")).toBe(false);
    expect(Buffer.from(result.value.bytes).includes("WGS-84")).toBe(false);
    expect(Buffer.from(result.value.bytes).includes("2026:05:01")).toBe(false);
  });
});
