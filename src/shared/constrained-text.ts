import { createBrandedValidator, type Brand } from "./brand";
import { err, ok, type Result } from "./result";

export type ConstrainedTextError = "EMPTY" | "TOO_LONG" | "INVALID_CHARACTERS";

export type ConstrainedTextOptions = {
  readonly maxLength: number;
  readonly allowMultiline: boolean;
};

function hasForbiddenControlChar(input: string, allowMultiline: boolean): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (allowMultiline && (code === 0x0a || code === 0x09)) {
      continue;
    }
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

export function createConstrainedTextValidator<TBrand extends string>(
  options: ConstrainedTextOptions,
): (input: string) => Result<Brand<string, TBrand>, ConstrainedTextError> {
  return createBrandedValidator<string, TBrand, ConstrainedTextError>((input) => {
    const normalized = options.allowMultiline ? input.replaceAll("\r\n", "\n") : input;
    if (hasForbiddenControlChar(normalized, options.allowMultiline)) {
      return err("INVALID_CHARACTERS");
    }

    const trimmed = normalized.trim();
    if (trimmed.length === 0) {
      return err("EMPTY");
    }
    if (trimmed.length > options.maxLength) {
      return err("TOO_LONG");
    }

    return ok(trimmed);
  });
}
