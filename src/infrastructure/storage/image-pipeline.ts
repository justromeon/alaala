import sharp from "sharp";
import type { ImageStoreError } from "../../application/ports";
import { err, ok, type Result } from "../../shared/result";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 1600;
const WEBP_QUALITY = 82;

export type SupportedImageFormat = "jpeg" | "png" | "webp";

export type ImagePipelineError = Extract<
  ImageStoreError,
  { readonly kind: "INVALID_IMAGE" | "IMAGE_TOO_LARGE" }
>;

export type ProcessedImage = {
  readonly bytes: Uint8Array;
  readonly contentType: "image/webp";
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
};

const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;

function matchesBytesAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.byteLength < offset + expected.length) {
    return false;
  }

  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }

  return true;
}

export function detectImageFormat(bytes: Uint8Array): SupportedImageFormat | undefined {
  if (matchesBytesAt(bytes, 0, JPEG_MAGIC)) {
    return "jpeg";
  }

  if (matchesBytesAt(bytes, 0, PNG_MAGIC)) {
    return "png";
  }

  if (matchesBytesAt(bytes, 0, RIFF_MAGIC) && matchesBytesAt(bytes, 8, WEBP_MAGIC)) {
    return "webp";
  }

  return undefined;
}

export async function processMemoryImage(
  bytes: Uint8Array,
): Promise<Result<ProcessedImage, ImagePipelineError>> {
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    return err({
      kind: "IMAGE_TOO_LARGE",
      maxBytes: MAX_IMAGE_BYTES,
    });
  }

  const detectedFormat = detectImageFormat(bytes);
  if (detectedFormat === undefined) {
    return err({
      kind: "INVALID_IMAGE",
      reason: "Unsupported or invalid image format; expected JPEG, PNG, or WebP",
    });
  }

  try {
    const metadata = await sharp(bytes, { failOn: "error" }).metadata();
    if (metadata.format !== detectedFormat || metadata.width <= 0 || metadata.height <= 0) {
      return err({
        kind: "INVALID_IMAGE",
        reason: "Image payload does not match its declared format or has invalid dimensions",
      });
    }

    // `.rotate()` applies EXIF orientation to pixels, `.toColorspace("srgb")` normalizes
    // wide-gamut photos before metadata stripping, and omitting `.keepMetadata()` strips all
    // EXIF (including GPS), XMP, and IPTC metadata during WebP re-encoding.
    const { data, info } = await sharp(bytes, { failOn: "error" })
      .rotate()
      .resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toColorspace("srgb")
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });

    const outputBytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

    return ok({
      bytes: outputBytes,
      contentType: "image/webp",
      byteLength: outputBytes.byteLength,
      width: info.width,
      height: info.height,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "Unable to decode image payload";
    return err({
      kind: "INVALID_IMAGE",
      reason: detail,
    });
  }
}
