import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createUtcTimestamp,
  toEpochMs,
  utcTimestampFromEpochMs,
  type Seconds,
  type UtcTimestamp,
} from "../../shared/time";
import {
  CACHE_CONTROL_PRIVATE_BUCKET,
  PRESIGN_BUCKET_SECONDS,
  PRESIGN_TTL_SECONDS,
  computePresignWindow,
} from "./presign-window";

const BUCKET_MS = 15 * 60 * 1000;
const TTL_MS = 30 * 60 * 1000;

function mustTimestamp(iso: string): UtcTimestamp {
  const result = createUtcTimestamp(iso);
  if (!result.ok) {
    throw new Error(`Expected valid timestamp fixture: ${iso}`);
  }
  return result.value;
}

describe("computePresignWindow", () => {
  it("quantizes timestamps to fixed 15-minute UTC buckets with a 30-minute TTL", () => {
    expect(PRESIGN_BUCKET_SECONDS).toBe(900);
    expect(PRESIGN_TTL_SECONDS).toBe(1800);
    expect(CACHE_CONTROL_PRIVATE_BUCKET).toBe("private, max-age=900");
    expectTypeOf(PRESIGN_BUCKET_SECONDS).toEqualTypeOf<Seconds>();
    expectTypeOf(PRESIGN_TTL_SECONDS).toEqualTypeOf<Seconds>();

    const atStart = computePresignWindow(mustTimestamp("2026-05-01T10:00:00.000Z"));
    const midBucket = computePresignWindow(mustTimestamp("2026-05-01T10:07:32.456Z"));
    const atEndOfBucket = computePresignWindow(mustTimestamp("2026-05-01T10:14:59.999Z"));
    const nextBucket = computePresignWindow(mustTimestamp("2026-05-01T10:15:00.000Z"));

    expect(atStart).toEqual({
      ok: true,
      value: {
        bucketStart: "2026-05-01T10:00:00.000Z",
        expiresAt: "2026-05-01T10:30:00.000Z",
        ttlSeconds: 1800,
      },
    });
    expect(midBucket).toEqual(atStart);
    expect(atEndOfBucket).toEqual(atStart);
    expect(nextBucket).toEqual({
      ok: true,
      value: {
        bucketStart: "2026-05-01T10:15:00.000Z",
        expiresAt: "2026-05-01T10:45:00.000Z",
        ttlSeconds: 1800,
      },
    });
  });

  it("returns an error instead of throwing when expiresAt would overflow year 9999", () => {
    const overflow = computePresignWindow(mustTimestamp("9999-12-31T23:45:00.000Z"));
    expect(overflow).toEqual({ ok: false, error: "INVALID_TIMESTAMP" });
  });

  it("produces identical quantized timestamps within any 15-minute bucket and keeps remaining validity within (15m, 30m]", async () => {
    const minBucketIndex = Math.floor(Date.UTC(1970, 0, 1) / BUCKET_MS);
    const maxBucketIndex = Math.floor(Date.UTC(2999, 11, 31, 23, 0, 0) / BUCKET_MS);

    await fc.assert(
      fc.property(
        fc.integer({ min: minBucketIndex, max: maxBucketIndex }),
        fc.integer({ min: 0, max: BUCKET_MS - 1 }),
        fc.integer({ min: 0, max: BUCKET_MS - 1 }),
        (bucketIndex, offsetA, offsetB) => {
          const tsA = utcTimestampFromEpochMs(bucketIndex * BUCKET_MS + offsetA);
          const tsB = utcTimestampFromEpochMs(bucketIndex * BUCKET_MS + offsetB);
          expect(tsA.ok).toBe(true);
          expect(tsB.ok).toBe(true);
          if (!tsA.ok || !tsB.ok) return;

          const windowA = computePresignWindow(tsA.value);
          const windowB = computePresignWindow(tsB.value);
          expect(windowA.ok).toBe(true);
          expect(windowB.ok).toBe(true);
          if (!windowA.ok || !windowB.ok) return;

          // Identical quantized window across any two instants in the same 15-minute bucket.
          expect(windowA.value).toEqual(windowB.value);

          const bucketStartMs = toEpochMs(windowA.value.bucketStart);
          const expiresAtMs = toEpochMs(windowA.value.expiresAt);
          const nowAMs = toEpochMs(tsA.value);

          // Exact 15-minute alignment and 30-minute TTL.
          expect(bucketStartMs % BUCKET_MS).toBe(0);
          expect(expiresAtMs - bucketStartMs).toBe(TTL_MS);
          expect(windowA.value.ttlSeconds).toBe(1800);

          // Remaining validity is always strictly > 15 minutes and <= 30 minutes (within 15–30 min).
          const remainingMs = expiresAtMs - nowAMs;
          expect(remainingMs).toBeGreaterThan(BUCKET_MS);
          expect(remainingMs).toBeLessThanOrEqual(TTL_MS);

          // Idempotent on the quantized bucket boundary.
          expect(computePresignWindow(windowA.value.bucketStart)).toEqual(windowA);
        },
      ),
    );
  });

  it("advances bucketStart by exactly 15 minutes when crossing a bucket boundary", async () => {
    const minBucketIndex = Math.floor(Date.UTC(1970, 0, 1) / BUCKET_MS);
    const maxBucketIndex = Math.floor(Date.UTC(2999, 11, 31, 22, 0, 0) / BUCKET_MS);

    await fc.assert(
      fc.property(fc.integer({ min: minBucketIndex, max: maxBucketIndex }), (bucketIndex) => {
        const beforeBoundary = utcTimestampFromEpochMs((bucketIndex + 1) * BUCKET_MS - 1);
        const atBoundary = utcTimestampFromEpochMs((bucketIndex + 1) * BUCKET_MS);
        expect(beforeBoundary.ok).toBe(true);
        expect(atBoundary.ok).toBe(true);
        if (!beforeBoundary.ok || !atBoundary.ok) return;

        const prevWindow = computePresignWindow(beforeBoundary.value);
        const nextWindow = computePresignWindow(atBoundary.value);
        expect(prevWindow.ok).toBe(true);
        expect(nextWindow.ok).toBe(true);
        if (!prevWindow.ok || !nextWindow.ok) return;

        expect(
          toEpochMs(nextWindow.value.bucketStart) - toEpochMs(prevWindow.value.bucketStart),
        ).toBe(BUCKET_MS);
      }),
    );
  });
});
