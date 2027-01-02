import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createOccurrenceYear, type OccurrenceYear } from "../../domain/occasion-reminder";
import { createMemberId, generateMemberId, type MemberId } from "../../domain/member";
import { createOccasionId, generateOccasionId, type OccasionId } from "../../domain/occasion";
import {
  buildRsvpUrl,
  createRsvpSigningSecret,
  signRsvpToken,
  verifyRsvpToken,
  type RsvpSigningSecret,
  type SignedRsvpToken,
} from "./rsvp-token";

function mustSecret(raw: string): RsvpSigningSecret {
  const parsed = createRsvpSigningSecret(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test secret: ${parsed.error}`);
  }
  return parsed.value;
}

function mustYear(year: number): OccurrenceYear {
  const parsed = createOccurrenceYear(year);
  if (!parsed.ok) {
    throw new Error(`Invalid test year: ${String(year)}`);
  }
  return parsed.value;
}

function mustOccasionId(raw: string): OccasionId {
  const parsed = createOccasionId(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test occasion id: ${raw}`);
  }
  return parsed.value;
}

function mustMemberId(raw: string): MemberId {
  const parsed = createMemberId(raw);
  if (!parsed.ok) {
    throw new Error(`Invalid test member id: ${raw}`);
  }
  return parsed.value;
}

const VALID_SECRET = mustSecret("alaala-test-rsvp-signing-secret-0123456789");
const OTHER_SECRET = mustSecret("alaala-other-rsvp-signing-secret-9876543210");

describe("createRsvpSigningSecret", () => {
  it("accepts secrets of at least 32 characters and rejects empty or too-short values", () => {
    expect(createRsvpSigningSecret("")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createRsvpSigningSecret("   ")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createRsvpSigningSecret("a".repeat(31))).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(createRsvpSigningSecret("a".repeat(32)).ok).toBe(true);
  });

  it("enforces nominal brand separation at compile time", () => {
    expectTypeOf<RsvpSigningSecret>().not.toEqualTypeOf<string>();
    expectTypeOf<SignedRsvpToken>().not.toEqualTypeOf<string>();
  });
});

describe("signRsvpToken & verifyRsvpToken", () => {
  it("signs and verifies a payload scoped to (occasionId, occurrenceYear, memberId)", () => {
    const payload = {
      occasionId: mustOccasionId("11111111-1111-4111-8111-111111111111"),
      occurrenceYear: mustYear(2026),
      memberId: mustMemberId("22222222-2222-4222-8222-222222222222"),
    };

    const token = signRsvpToken(payload, VALID_SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    const verified = verifyRsvpToken(token, VALID_SECRET);
    expect(verified).toEqual({ ok: true, value: payload });
  });

  it("rejects tokens signed with a different secret, tampered payloads, tampered signatures, and malformed inputs", () => {
    const payload = {
      occasionId: generateOccasionId(),
      occurrenceYear: mustYear(2027),
      memberId: generateMemberId(),
    };
    const token = signRsvpToken(payload, VALID_SECRET);
    const [encodedPayload, signature] = token.split(".");

    expect(verifyRsvpToken(token, OTHER_SECRET)).toEqual({ ok: false, error: "INVALID_TOKEN" });
    expect(verifyRsvpToken("", VALID_SECRET)).toEqual({ ok: false, error: "INVALID_TOKEN" });
    expect(verifyRsvpToken("not-a-token", VALID_SECRET)).toEqual({
      ok: false,
      error: "INVALID_TOKEN",
    });
    expect(
      verifyRsvpToken(`${encodedPayload ?? ""}.${signature ?? ""}.extra`, VALID_SECRET),
    ).toEqual({ ok: false, error: "INVALID_TOKEN" });

    const tamperedPayload = Buffer.from(
      `v1:${payload.occasionId}:2028:${payload.memberId}`,
      "utf8",
    ).toString("base64url");
    expect(verifyRsvpToken(`${tamperedPayload}.${signature ?? ""}`, VALID_SECRET)).toEqual({
      ok: false,
      error: "INVALID_TOKEN",
    });

    const flippedSig = (signature ?? "").startsWith("A")
      ? `B${(signature ?? "").slice(1)}`
      : `A${(signature ?? "").slice(1)}`;
    expect(verifyRsvpToken(`${encodedPayload ?? ""}.${flippedSig}`, VALID_SECRET)).toEqual({
      ok: false,
      error: "INVALID_TOKEN",
    });
  });

  it("round-trips arbitrary valid payloads and builds canonical RSVP URLs", async () => {
    await fc.assert(
      fc.property(
        fc.uuid(),
        fc.integer({ min: 1, max: 9999 }),
        fc.uuid(),
        (rawOccasionId, rawYear, rawMemberId) => {
          const payload = {
            occasionId: mustOccasionId(rawOccasionId),
            occurrenceYear: mustYear(rawYear),
            memberId: mustMemberId(rawMemberId),
          };
          const token = signRsvpToken(payload, VALID_SECRET);
          const verified = verifyRsvpToken(token, VALID_SECRET);
          expect(verified).toEqual({ ok: true, value: payload });

          const url = buildRsvpUrl("https://alaala.example.com", token);
          const parsedUrl = new URL(url);
          expect(parsedUrl.origin).toBe("https://alaala.example.com");
          expect(parsedUrl.pathname).toBe("/rsvp");
          expect(parsedUrl.searchParams.get("token")).toBe(token);
        },
      ),
      { numRuns: 50 },
    );
  });
});
