import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTE_LENGTH = 32;

export function generateOpaqueToken(): string {
  return randomBytes(TOKEN_BYTE_LENGTH).toString("base64url");
}

export function hashOpaqueToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}
