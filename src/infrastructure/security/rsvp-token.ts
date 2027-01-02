import { createHmac, timingSafeEqual } from "node:crypto";
import { createMemberId, type MemberId } from "../../domain/member";
import { createOccasionId, type OccasionId } from "../../domain/occasion";
import { createOccurrenceYear, type OccurrenceYear } from "../../domain/occasion-reminder";
import { createBrandedTransform, createBrandedValidator, type Brand } from "../../shared/brand";
import { err, ok, type Result } from "../../shared/result";

const TOKEN_VERSION = "v1";
const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

export const MIN_RSVP_SIGNING_SECRET_LENGTH = 32;

export type RsvpSigningSecret = Brand<string, "RsvpSigningSecret">;
export type RsvpSigningSecretError = "TOO_SHORT";

export type SignedRsvpToken = Brand<string, "SignedRsvpToken">;
export type RsvpTokenError = "INVALID_TOKEN";

export type RsvpTokenPayload = {
  readonly occasionId: OccasionId;
  readonly occurrenceYear: OccurrenceYear;
  readonly memberId: MemberId;
};

export const createRsvpSigningSecret = createBrandedValidator<
  string,
  "RsvpSigningSecret",
  RsvpSigningSecretError
>((input) => {
  const trimmed = input.trim();
  if (trimmed.length < MIN_RSVP_SIGNING_SECRET_LENGTH) {
    return err("TOO_SHORT");
  }
  return ok(trimmed);
});

const brandSignedRsvpToken = createBrandedTransform<string, string, "SignedRsvpToken">(
  (value) => value,
);

function computeSignatureDigest(encodedPayload: string, secret: RsvpSigningSecret): Buffer {
  return createHmac("sha256", secret).update(encodedPayload, "utf8").digest();
}

export function signRsvpToken(
  payload: RsvpTokenPayload,
  secret: RsvpSigningSecret,
): SignedRsvpToken {
  const rawPayload = `${TOKEN_VERSION}:${payload.occasionId}:${String(payload.occurrenceYear)}:${payload.memberId}`;
  const encodedPayload = Buffer.from(rawPayload, "utf8").toString("base64url");
  const signature = computeSignatureDigest(encodedPayload, secret).toString("base64url");
  return brandSignedRsvpToken(`${encodedPayload}.${signature}`);
}

function parseDecodedPayload(decoded: string): Result<RsvpTokenPayload, RsvpTokenError> {
  const segments = decoded.split(":");
  if (segments.length !== 4) {
    return err("INVALID_TOKEN");
  }

  const [version, rawOccasionId, rawOccurrenceYear, rawMemberId] = segments;
  if (
    version !== TOKEN_VERSION ||
    rawOccasionId === undefined ||
    rawOccurrenceYear === undefined ||
    rawMemberId === undefined
  ) {
    return err("INVALID_TOKEN");
  }

  if (!/^\d+$/.test(rawOccurrenceYear)) {
    return err("INVALID_TOKEN");
  }

  const occasionId = createOccasionId(rawOccasionId);
  const occurrenceYear = createOccurrenceYear(Number(rawOccurrenceYear));
  const memberId = createMemberId(rawMemberId);
  if (!occasionId.ok || !occurrenceYear.ok || !memberId.ok) {
    return err("INVALID_TOKEN");
  }

  return ok({
    occasionId: occasionId.value,
    occurrenceYear: occurrenceYear.value,
    memberId: memberId.value,
  });
}

function hasValidSignature(
  encodedPayload: string,
  encodedSignature: string,
  secret: RsvpSigningSecret,
): boolean {
  if (!BASE64URL_REGEX.test(encodedPayload) || !BASE64URL_REGEX.test(encodedSignature)) {
    return false;
  }

  const expectedDigest = computeSignatureDigest(encodedPayload, secret);
  const providedDigest = Buffer.from(encodedSignature, "base64url");
  if (providedDigest.length !== expectedDigest.length) {
    return false;
  }
  if (providedDigest.toString("base64url") !== encodedSignature) {
    return false;
  }
  return timingSafeEqual(expectedDigest, providedDigest);
}

export function verifyRsvpToken(
  rawToken: string,
  secret: RsvpSigningSecret,
): Result<RsvpTokenPayload, RsvpTokenError> {
  const parts = rawToken.split(".");
  if (parts.length !== 2) {
    return err("INVALID_TOKEN");
  }

  const [encodedPayload, encodedSignature] = parts;
  if (
    encodedPayload === undefined ||
    encodedSignature === undefined ||
    !hasValidSignature(encodedPayload, encodedSignature, secret)
  ) {
    return err("INVALID_TOKEN");
  }

  const decoded = Buffer.from(encodedPayload, "base64url").toString("utf8");
  return parseDecodedPayload(decoded);
}

export function buildRsvpUrl(appBaseUrl: string, token: SignedRsvpToken): string {
  const normalizedBase = appBaseUrl.replace(/\/+$/, "");
  return `${normalizedBase}/rsvp?token=${encodeURIComponent(token)}`;
}
