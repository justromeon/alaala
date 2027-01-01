import { createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";

export type ImageKey = Brand<string, "ImageKey">;
export type ImageKeyError = "INVALID_IMAGE_KEY";

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const createImageKey = createBrandedValidator<string, "ImageKey", ImageKeyError>((input) => {
  if (
    input.length === 0 ||
    input.startsWith("/") ||
    input.includes("..") ||
    /\s/.test(input) ||
    hasControlChar(input)
  ) {
    return err("INVALID_IMAGE_KEY");
  }

  return ok(input);
});

function isSafeKeySegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !segment.includes("..") &&
    !/\s/.test(segment) &&
    !hasControlChar(segment)
  );
}

export function createMemoryImageKey(
  authorId: string,
  recipientId: string,
  imageId: string,
): Result<ImageKey, ImageKeyError> {
  if (!isSafeKeySegment(authorId) || !isSafeKeySegment(recipientId) || !isSafeKeySegment(imageId)) {
    return err("INVALID_IMAGE_KEY");
  }

  return createImageKey(`memories/${authorId}/${recipientId}/${imageId}.webp`);
}
