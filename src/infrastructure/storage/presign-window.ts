import { err, ok, type Result } from "../../shared/result";
import {
  addMilliseconds,
  createSeconds,
  secondsToMilliseconds,
  toEpochMs,
  utcTimestampFromEpochMs,
  type Seconds,
  type UtcTimestamp,
} from "../../shared/time";

function mustSeconds(value: number): Seconds {
  const result = createSeconds(value);
  if (!result.ok) {
    throw new Error(`Invalid duration constant: ${String(value)}s`);
  }
  return result.value;
}

export const PRESIGN_BUCKET_SECONDS = mustSeconds(15 * 60);
export const PRESIGN_TTL_SECONDS = mustSeconds(30 * 60);
export const PRESIGN_BUCKET_MS = secondsToMilliseconds(PRESIGN_BUCKET_SECONDS);
export const PRESIGN_TTL_MS = secondsToMilliseconds(PRESIGN_TTL_SECONDS);

export const CACHE_CONTROL_PRIVATE_BUCKET = `private, max-age=${String(PRESIGN_BUCKET_SECONDS)}`;

export type PresignWindow = {
  readonly bucketStart: UtcTimestamp;
  readonly expiresAt: UtcTimestamp;
  readonly ttlSeconds: Seconds;
};

export type PresignWindowError = "INVALID_TIMESTAMP";

export function computePresignWindow(now: UtcTimestamp): Result<PresignWindow, PresignWindowError> {
  const bucketStartMs = Math.floor(toEpochMs(now) / PRESIGN_BUCKET_MS) * PRESIGN_BUCKET_MS;
  const bucketStartResult = utcTimestampFromEpochMs(bucketStartMs);
  if (!bucketStartResult.ok) {
    return err("INVALID_TIMESTAMP");
  }

  const expiresAtResult = addMilliseconds(bucketStartResult.value, PRESIGN_TTL_MS);
  if (!expiresAtResult.ok) {
    return err("INVALID_TIMESTAMP");
  }

  return ok({
    bucketStart: bucketStartResult.value,
    expiresAt: expiresAtResult.value,
    ttlSeconds: PRESIGN_TTL_SECONDS,
  });
}
