/**
 * Compile-time and runtime exhaustiveness guard for discriminated unions.
 * If a union variant is unhandled, TypeScript rejects passing it to `never`.
 */
export function assertNever(value: never, message?: string): never {
  throw new Error(message ?? `Unexpected exhaustive variant: ${JSON.stringify(value)}`);
}
