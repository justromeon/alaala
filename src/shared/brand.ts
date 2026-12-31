import { ok, type Result } from "./result";

declare const brandSymbol: unique symbol;

/**
 * Zero-runtime-cost nominal wrapper over a primitive or object (Haskell's `newtype`).
 * Because `brandSymbol` is never exported and ESLint bans `as` assertions, values of a
 * branded type can only be produced by smart constructors defined via this module.
 */
export type Brand<T, Tag extends string> = T & {
  readonly [brandSymbol]: Tag;
};

/**
 * Builds a smart constructor that validates (and optionally canonicalizes) a raw input
 * before branding it. Use when construction can fail (e.g. EmailAddress, CartQty, String50).
 */
export function createBrandedValidator<Raw, Tag extends string, E>(
  parse: (input: Raw) => Result<Raw, E>,
): (input: Raw) => Result<Brand<Raw, Tag>, E> {
  return (input: Raw): Result<Brand<Raw, Tag>, E> => {
    const parsed = parse(input);
    if (!parsed.ok) {
      return parsed;
    }
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- sole trusted branding seam
    return ok(parsed.value as Brand<Raw, Tag>);
  };
}

/**
 * Builds a total smart constructor that transforms or generates a valid value before
 * branding it (e.g. unit conversions, truncation, UUID generation).
 */
export function createBrandedTransform<Input, Raw, Tag extends string>(
  transform: (input: Input) => Raw,
): (input: Input) => Brand<Raw, Tag> {
  return (input: Input): Brand<Raw, Tag> => {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- sole trusted branding seam
    return transform(input) as Brand<Raw, Tag>;
  };
}
