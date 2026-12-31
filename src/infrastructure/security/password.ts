import { hash, verify, type Options } from "@node-rs/argon2";
import { createPasswordHash, type PasswordHash, type PlainPassword } from "../../domain/member";

// OWASP recommended minimum Argon2id parameters (19 MiB memory, 2 iterations, 1 thread).
// @node-rs/argon2 defaults to Algorithm.Argon2id (verified below by createPasswordHash requiring $argon2id$).
const ARGON2ID_OPTIONS: Options = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

// Precomputed valid Argon2id hash used to equalize timing when a login email does not exist.
const DUMMY_ARGON2ID_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$MOv3xDgjboAIWU2fqAJqxg$ZqhhNeZ+OgbVQb6RC9LH3lxTeHV9cswLdUtoZdHJMyk";

const DUMMY_TIMING_CANDIDATE = "alaala-timing-equalizer";

export async function hashPassword(password: PlainPassword): Promise<PasswordHash> {
  const encoded = await hash(password, ARGON2ID_OPTIONS);
  const branded = createPasswordHash(encoded);
  if (!branded.ok) {
    throw new Error("Argon2id hasher did not return a valid $argon2id$ PHC string");
  }
  return branded.value;
}

export async function verifyPassword(
  storedHash: PasswordHash,
  candidate: string,
): Promise<boolean> {
  try {
    return await verify(storedHash, candidate);
  } catch {
    return false;
  }
}

export async function equalizePasswordTiming(): Promise<void> {
  try {
    await verify(DUMMY_ARGON2ID_HASH, DUMMY_TIMING_CANDIDATE);
  } catch {
    // Ignore errors; used strictly for timing parity.
  }
}
