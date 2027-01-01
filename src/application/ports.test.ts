import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createImageKey, createMemoryImageKey, type ImageKey } from "./ports";

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

describe("createImageKey", () => {
  it("accepts versioned S3 object keys and rejects empty, traversal, leading-slash, whitespace, or control-char keys", () => {
    expect(createImageKey("memories/author-1/recipient-2/img-3.webp")).toEqual({
      ok: true,
      value: "memories/author-1/recipient-2/img-3.webp",
    });

    expect(createImageKey("")).toEqual({ ok: false, error: "INVALID_IMAGE_KEY" });
    expect(createImageKey("/memories/a/b/c.webp")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createImageKey("memories/../secret.webp")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createImageKey("memories/a/b/my photo.webp")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createImageKey("memories/a/b/img\u0000.webp")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
  });

  it("enforces key safety invariants across arbitrary strings", async () => {
    await fc.assert(
      fc.property(fc.string(), (raw) => {
        const result = createImageKey(raw);
        const expectedValid =
          raw.length > 0 &&
          !raw.startsWith("/") &&
          !raw.includes("..") &&
          !/\s/.test(raw) &&
          !hasControlChar(raw);

        expect(result.ok).toBe(expectedValid);
        if (result.ok) {
          expect(result.value).toBe(raw);
          expectTypeOf(result.value).toEqualTypeOf<ImageKey>();
        }
      }),
    );
  });

  it("keeps ImageKey nominally distinct from raw string", () => {
    expectTypeOf<string>().not.toExtend<ImageKey>();
  });
});

describe("createMemoryImageKey", () => {
  it("builds versioned keys and rejects empty, dot, slash, traversal, whitespace, or control-char segments", () => {
    expect(createMemoryImageKey("author-1", "recipient-2", "img-3")).toEqual({
      ok: true,
      value: "memories/author-1/recipient-2/img-3.webp",
    });

    expect(createMemoryImageKey(".", "recipient-2", "img-3")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createMemoryImageKey("..", "recipient-2", "img-3")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createMemoryImageKey("author/1", "recipient-2", "img-3")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createMemoryImageKey("author-1", "recipient\\2", "img-3")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
    expect(createMemoryImageKey("author-1", "recipient-2", "")).toEqual({
      ok: false,
      error: "INVALID_IMAGE_KEY",
    });
  });
});
