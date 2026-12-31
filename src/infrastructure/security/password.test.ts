import { describe, expect, it } from "vitest";
import { createPlainPassword } from "../../domain/member";
import { hashPassword, verifyPassword, verifyPasswordAgainstDummy } from "./password";

describe("Argon2id password hashing", () => {
  it("hashes passwords with Argon2id and verifies matching vs non-matching candidates", async () => {
    const password = createPlainPassword("correct horse battery staple");
    if (!password.ok) {
      throw new Error("expected valid password");
    }

    const hash = await hashPassword(password.value);
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hash, "correct horse battery staple")).toBe(true);
    expect(await verifyPassword(hash, "wrong password")).toBe(false);
    expect(await verifyPasswordAgainstDummy("any password")).toBe(false);
  });
});
