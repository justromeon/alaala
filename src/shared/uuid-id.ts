import { randomUUID } from "node:crypto";
import { createBrandedTransform, createBrandedValidator, type Brand } from "./brand";
import { err, ok, type Result } from "./result";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type UuidIdFactory<Tag extends string, Err extends string> = {
  readonly parse: (input: string) => Result<Brand<string, Tag>, Err>;
  readonly generate: () => Brand<string, Tag>;
};

export function createUuidIdFactory<Tag extends string, Err extends string>(
  invalidError: Err,
): UuidIdFactory<Tag, Err> {
  const parse = createBrandedValidator<string, Tag, Err>((input) => {
    if (!UUID_REGEX.test(input)) {
      return err(invalidError);
    }
    return ok(input.toLowerCase());
  });

  const brand = createBrandedTransform<string, string, Tag>((id) => id);

  return {
    parse,
    generate(): Brand<string, Tag> {
      return brand(randomUUID());
    },
  };
}
