import { createHash, randomBytes } from "node:crypto";
import { createBrandedTransform, type Brand } from "../../shared/brand";

const TOKEN_BYTE_LENGTH = 32;

export type OpaqueToken = Brand<string, "OpaqueToken">;
export type TokenHash = Brand<string, "TokenHash">;

const brandOpaqueToken = createBrandedTransform<string, string, "OpaqueToken">((value) => value);
const brandTokenHash = createBrandedTransform<string, string, "TokenHash">((value) => value);

export function generateOpaqueToken(): OpaqueToken {
  return brandOpaqueToken(randomBytes(TOKEN_BYTE_LENGTH).toString("base64url"));
}

export function hashOpaqueToken(rawToken: string): TokenHash {
  return brandTokenHash(createHash("sha256").update(rawToken).digest("hex"));
}
