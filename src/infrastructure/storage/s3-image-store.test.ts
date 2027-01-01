import { randomUUID } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createImageKey } from "../../application/ports";
import { loadDotEnvIfPresent } from "../../config/env";
import { createUtcTimestamp, type UtcTimestamp } from "../../shared/time";
import { createFakeClock } from "../../testing/fakes";
import { systemClock } from "../clock";
import { MAX_IMAGE_BYTES } from "./image-pipeline";
import { createS3ImageStore, type S3ImageStore } from "./s3-image-store";

loadDotEnvIfPresent();

const MINIO_INTERNAL_ENDPOINT = process.env["S3_INTERNAL_ENDPOINT"] ?? "http://127.0.0.1:9000";
const MINIO_PUBLIC_ENDPOINT = process.env["S3_PUBLIC_ENDPOINT"] ?? "http://localhost:9000";
const MINIO_REGION = process.env["S3_REGION"] ?? "us-east-1";
const MINIO_ACCESS_KEY_ID = process.env["S3_ACCESS_KEY_ID"] ?? "alaala";
const MINIO_SECRET_ACCESS_KEY = process.env["S3_SECRET_ACCESS_KEY"] ?? "alaalasecret";

function mustTimestamp(iso: string): UtcTimestamp {
  const parsed = createUtcTimestamp(iso);
  if (!parsed.ok) {
    throw new Error(`Expected valid timestamp fixture: ${iso}`);
  }
  return parsed.value;
}

function formatAmzDate(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${String(date.getUTCFullYear())}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

describe("S3ImageStore contract tests against MinIO", () => {
  const testBucket = `alaala-test-${randomUUID().slice(0, 12)}`;
  let adminClient: S3Client;
  let store: S3ImageStore;

  beforeAll(async () => {
    adminClient = new S3Client({
      endpoint: MINIO_INTERNAL_ENDPOINT,
      region: MINIO_REGION,
      credentials: {
        accessKeyId: MINIO_ACCESS_KEY_ID,
        secretAccessKey: MINIO_SECRET_ACCESS_KEY,
      },
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });

    await adminClient.send(new CreateBucketCommand({ Bucket: testBucket }));

    store = createS3ImageStore({
      internalEndpoint: MINIO_INTERNAL_ENDPOINT,
      publicEndpoint: MINIO_PUBLIC_ENDPOINT,
      region: MINIO_REGION,
      bucket: testBucket,
      accessKeyId: MINIO_ACCESS_KEY_ID,
      secretAccessKey: MINIO_SECRET_ACCESS_KEY,
      forcePathStyle: true,
    });
  });

  afterAll(async () => {
    store.close();
    store.close();

    try {
      let continuationToken: string | undefined;
      do {
        const listed = await adminClient.send(
          new ListObjectsV2Command({
            Bucket: testBucket,
            ...(continuationToken !== undefined ? { ContinuationToken: continuationToken } : {}),
          }),
        );

        for (const obj of listed.Contents ?? []) {
          if (obj.Key !== undefined) {
            await adminClient.send(
              new DeleteObjectCommand({
                Bucket: testBucket,
                Key: obj.Key,
              }),
            );
          }
        }

        continuationToken = listed.IsTruncated === true ? listed.NextContinuationToken : undefined;
      } while (continuationToken !== undefined);

      await adminClient.send(new DeleteBucketCommand({ Bucket: testBucket }));
    } finally {
      adminClient.destroy();
    }
  });

  it("uploads, resizes to <=1600px WebP, strips EXIF/GPS, keeps object private, and serves via bucketed presigned GET URL with Cache-Control", async () => {
    const jpegWithExifAndGps = new Uint8Array(
      await sharp({
        create: {
          width: 2000,
          height: 1200,
          channels: 3,
          background: { r: 180, g: 90, b: 140 },
        },
      })
        .jpeg()
        .withExif({
          IFD0: {
            Make: "MinioContractCam",
            Model: "GPSPhoneX",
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

    const putResult = await store.putMemoryImage({
      authorId: "author-1",
      recipientId: "recipient-2",
      bytes: jpegWithExifAndGps,
    });

    expect(putResult.ok).toBe(true);
    if (!putResult.ok) return;

    expect(putResult.value.key).toMatch(
      /^memories\/author-1\/recipient-2\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/,
    );
    expect(putResult.value.contentType).toBe("image/webp");
    expect(putResult.value.byteLength).toBeGreaterThan(0);

    // Unsigned direct GET must be rejected because the bucket/object is private.
    const unsignedResponse = await fetch(
      `${MINIO_PUBLIC_ENDPOINT}/${testBucket}/${putResult.value.key}`,
    );
    expect(unsignedResponse.status).toBe(403);

    // Presigned GET URL signed with current clock must be fetchable against MinIO.
    const now = systemClock.now();
    const expectedBucketMs = Math.floor(Date.parse(now) / (15 * 60 * 1000)) * (15 * 60 * 1000);
    const presignResult = await store.presignGetUrl(putResult.value.key, now);
    expect(presignResult.ok).toBe(true);
    if (!presignResult.ok) return;

    const signedUrl = new URL(presignResult.value);
    expect(signedUrl.origin).toBe(new URL(MINIO_PUBLIC_ENDPOINT).origin);
    expect(signedUrl.searchParams.get("X-Amz-Expires")).toBe("1800");
    expect(signedUrl.searchParams.get("X-Amz-Date")).toBe(
      formatAmzDate(new Date(expectedBucketMs)),
    );

    const fetched = await fetch(presignResult.value);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/webp");
    expect(fetched.headers.get("cache-control")).toBe("private, max-age=900");

    const downloadedBytes = new Uint8Array(await fetched.arrayBuffer());
    expect(downloadedBytes.byteLength).toBe(putResult.value.byteLength);

    const meta = await sharp(downloadedBytes).metadata();
    expect(meta.format).toBe("webp");
    // 2000x1200 with EXIF orientation 6 -> rotated 1200x2000 -> resized inside 1600x1600 -> 960x1600.
    expect(meta.width).toBe(960);
    expect(meta.height).toBe(1600);
    expect(meta.exif).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(Buffer.from(downloadedBytes).includes("MinioContractCam")).toBe(false);
    expect(Buffer.from(downloadedBytes).includes("WGS-84")).toBe(false);
  });

  it("stores PNG and WebP under distinct versioned keys and cleanly deletes superseded keys", async () => {
    const pngBytes = new Uint8Array(
      await sharp({
        create: {
          width: 320,
          height: 240,
          channels: 4,
          background: { r: 10, g: 120, b: 220, alpha: 1 },
        },
      })
        .png()
        .toBuffer(),
    );
    const webpBytes = new Uint8Array(
      await sharp({
        create: { width: 400, height: 300, channels: 3, background: { r: 40, g: 200, b: 80 } },
      })
        .webp()
        .toBuffer(),
    );

    const first = await store.putMemoryImage({
      authorId: "author-replace",
      recipientId: "recipient-replace",
      bytes: pngBytes,
    });
    const second = await store.putMemoryImage({
      authorId: "author-replace",
      recipientId: "recipient-replace",
      bytes: webpBytes,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.value.key).not.toBe(second.value.key);

    const now = systemClock.now();
    const firstUrl = await store.presignGetUrl(first.value.key, now);
    const secondUrl = await store.presignGetUrl(second.value.key, now);
    expect(firstUrl.ok).toBe(true);
    expect(secondUrl.ok).toBe(true);
    if (!firstUrl.ok || !secondUrl.ok) return;

    expect((await fetch(firstUrl.value)).status).toBe(200);
    expect((await fetch(secondUrl.value)).status).toBe(200);

    // Delete the superseded key and verify it is gone while the replacement remains readable.
    expect(await store.deleteObject(first.value.key)).toEqual({ ok: true, value: undefined });
    expect((await fetch(firstUrl.value)).status).toBe(404);
    expect((await fetch(secondUrl.value)).status).toBe(200);

    // Deleting an already-deleted key is idempotent.
    expect(await store.deleteObject(first.value.key)).toEqual({ ok: true, value: undefined });
  });

  it("rejects non-images, spoofed headers, unsupported formats, oversized files, and bad key segments before writing to MinIO", async () => {
    const encoder = new TextEncoder();
    const gifBytes = new Uint8Array(
      await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 255, g: 0, b: 0 } },
      })
        .gif()
        .toBuffer(),
    );
    const oversized = new Uint8Array(MAX_IMAGE_BYTES + 1);
    oversized.set([0xff, 0xd8, 0xff, 0xe0], 0);
    const validPng = new Uint8Array(
      await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 255, b: 0 } },
      })
        .png()
        .toBuffer(),
    );

    const rejectCases = [
      {
        authorId: "rejected-author",
        recipientId: "rejected-recipient",
        bytes: encoder.encode("<html>nope</html>"),
        expectedKind: "INVALID_IMAGE" as const,
      },
      {
        authorId: "rejected-author",
        recipientId: "rejected-recipient",
        bytes: new Uint8Array([0xff, 0xd8, 0xff, ...encoder.encode("spoofed")]),
        expectedKind: "INVALID_IMAGE" as const,
      },
      {
        authorId: "rejected-author",
        recipientId: "rejected-recipient",
        bytes: gifBytes,
        expectedKind: "INVALID_IMAGE" as const,
      },
      {
        authorId: "rejected-author",
        recipientId: "rejected-recipient",
        bytes: oversized,
        expectedKind: "IMAGE_TOO_LARGE" as const,
      },
      {
        authorId: "../evil",
        recipientId: "rejected-recipient",
        bytes: validPng,
        expectedKind: "INVALID_IMAGE" as const,
      },
    ];

    for (const testCase of rejectCases) {
      const result = await store.putMemoryImage({
        authorId: testCase.authorId,
        recipientId: testCase.recipientId,
        bytes: testCase.bytes,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe(testCase.expectedKind);
      }
    }

    const listed = await adminClient.send(
      new ListObjectsV2Command({
        Bucket: testBucket,
        Prefix: "memories/rejected-author/",
      }),
    );
    expect(listed.Contents ?? []).toHaveLength(0);
  });

  it("quantizes presigned GET URLs from an injected Clock into identical 15-minute buckets signed against S3_PUBLIC_ENDPOINT", async () => {
    const splitEndpointStore = createS3ImageStore({
      internalEndpoint: MINIO_INTERNAL_ENDPOINT,
      publicEndpoint: "https://media.alaala.example",
      region: MINIO_REGION,
      bucket: testBucket,
      accessKeyId: MINIO_ACCESS_KEY_ID,
      secretAccessKey: MINIO_SECRET_ACCESS_KEY,
      forcePathStyle: true,
    });

    try {
      const keyResult = createImageKey("memories/author-1/recipient-2/sample-id.webp");
      expect(keyResult.ok).toBe(true);
      if (!keyResult.ok) return;

      const clock = createFakeClock(mustTimestamp("2026-05-01T10:00:00.000Z"));
      const atStart = await splitEndpointStore.presignGetUrl(keyResult.value, clock.now());

      clock.advanceMs(7 * 60 * 1000 + 30 * 1000);
      const midBucket = await splitEndpointStore.presignGetUrl(keyResult.value, clock.now());

      clock.set(mustTimestamp("2026-05-01T10:14:59.999Z"));
      const endOfBucket = await splitEndpointStore.presignGetUrl(keyResult.value, clock.now());

      clock.advanceMs(1);
      const nextBucket = await splitEndpointStore.presignGetUrl(keyResult.value, clock.now());

      expect(atStart.ok).toBe(true);
      expect(midBucket.ok).toBe(true);
      expect(endOfBucket.ok).toBe(true);
      expect(nextBucket.ok).toBe(true);
      if (!atStart.ok || !midBucket.ok || !endOfBucket.ok || !nextBucket.ok) return;

      // Exact byte-for-byte identical URL throughout the 15-minute bucket.
      expect(midBucket.value).toBe(atStart.value);
      expect(endOfBucket.value).toBe(atStart.value);
      expect(nextBucket.value).not.toBe(atStart.value);

      const firstUrl = new URL(atStart.value);
      expect(firstUrl.origin).toBe("https://media.alaala.example");
      expect(firstUrl.pathname).toBe(`/${testBucket}/${keyResult.value}`);
      expect(firstUrl.searchParams.get("X-Amz-Date")).toBe("20260501T100000Z");
      expect(firstUrl.searchParams.get("X-Amz-Expires")).toBe("1800");

      const secondUrl = new URL(nextBucket.value);
      expect(secondUrl.origin).toBe("https://media.alaala.example");
      expect(secondUrl.searchParams.get("X-Amz-Date")).toBe("20260501T101500Z");
      expect(secondUrl.searchParams.get("X-Amz-Expires")).toBe("1800");
    } finally {
      splitEndpointStore.close();
    }
  });

  it("returns STORAGE_UNAVAILABLE instead of throwing when object storage fails", async () => {
    const missingBucketStore = createS3ImageStore({
      internalEndpoint: MINIO_INTERNAL_ENDPOINT,
      publicEndpoint: MINIO_PUBLIC_ENDPOINT,
      region: MINIO_REGION,
      bucket: `alaala-missing-${randomUUID().slice(0, 12)}`,
      accessKeyId: MINIO_ACCESS_KEY_ID,
      secretAccessKey: MINIO_SECRET_ACCESS_KEY,
      forcePathStyle: true,
    });

    try {
      const validPng = new Uint8Array(
        await sharp({
          create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 30, b: 40 } },
        })
          .png()
          .toBuffer(),
      );

      const putResult = await missingBucketStore.putMemoryImage({
        authorId: "author-1",
        recipientId: "recipient-2",
        bytes: validPng,
      });
      expect(putResult.ok).toBe(false);
      if (!putResult.ok) {
        expect(putResult.error.kind).toBe("STORAGE_UNAVAILABLE");
      }

      const keyResult = createImageKey("memories/author-1/recipient-2/missing.webp");
      if (!keyResult.ok) return;

      const deleteResult = await missingBucketStore.deleteObject(keyResult.value);
      expect(deleteResult.ok).toBe(false);
      if (!deleteResult.ok) {
        expect(deleteResult.error.kind).toBe("STORAGE_UNAVAILABLE");
      }
    } finally {
      missingBucketStore.close();
    }
  });
});
