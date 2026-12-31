import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createImageKey, type ImageKey } from "./ports";

describe("createImageKey", () => {
  it("accepts versioned S3 object keys and rejects empty, traversal, leading-slash, or whitespace keys", () => {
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
  });

  it("enforces key safety invariants across arbitrary strings", async () => {
    await fc.assert(
      fc.property(fc.string(), (raw) => {
        const result = createImageKey(raw);
        const expectedValid =
          raw.length > 0 && !raw.startsWith("/") && !raw.includes("..") && !/\s/.test(raw);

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
