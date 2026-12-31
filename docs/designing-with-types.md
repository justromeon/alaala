# Designing with Types: Haskell to Idiomatic TypeScript

A reference mapping Scott Wlaschin's _Designing with Types_ (Haskell summary) onto idiomatic, mainstream TypeScript for this repository.

## Enforcement Map

| Haskell Concept / Technique                  | Idiomatic TypeScript Equivalent                                                                                      | Enforced By                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Atomic records + `Maybe Text`                | Cohesive `readonly` object types + `string \| undefined`                                                             | `strictNullChecks`, `exactOptionalPropertyTypes`, `strict-boolean-expressions`, [CODING_STANDARDS.md](../CODING_STANDARDS.md) |
| Zero-cost `newtype` wrappers                 | `Brand<T, Tag>` using unexported `unique symbol` ([brand.ts](../src/shared/brand.ts))                                | `tsc`, ESLint `consistent-type-assertions: never`                                                                             |
| Smart constructors returning `Either`        | `createBrandedValidator` returning `Result<T, E>` ([result.ts](../src/shared/result.ts)) + Zod at I/O boundaries     | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| Opaque module exports (omitting `(..)`)      | Export branded `type` + smart constructors; private `unique symbol` + banned `as`                                    | ESLint `consistent-type-assertions: never`, [brand.ts](../src/shared/brand.ts)                                                |
| Sum types replacing independent `Maybe`s     | Discriminated unions (`readonly kind: "..."`)                                                                        | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| `-Wincomplete-patterns` / `-Wall`            | Exhaustive `switch` + `assertNever` ([assert-never.ts](../src/shared/assert-never.ts))                               | ESLint `switch-exhaustiveness-check` (`allowDefaultCaseForExhaustiveSwitch: false`), `noImplicitReturns`                      |
| `Data.List.NonEmpty` or primary/secondary    | `NonEmptyArray<T>` (`readonly [T, ...T[]]`) ([non-empty.ts](../src/shared/non-empty.ts)) or `{ primary, secondary }` | `tsc`, `noUncheckedIndexedAccess`                                                                                             |
| Static validity sum type (`EmailStatus`)     | Discriminated union (`ValidEmail \| InvalidEmail`)                                                                   | `tsc`, ESLint `switch-exhaustiveness-check`                                                                                   |
| State machines + avoiding `-Wpartial-fields` | Per-state `readonly` types in a discriminated union + centralized transition functions                               | `tsc` narrowing, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                |
| Replacing `Bool` flags (`isEmailVerified`)   | `UnverifiedEmail \| VerifiedEmail` union carrying `verifiedAt` only when verified                                    | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| `WrappedString` constrained strings          | Shared factory over `createBrandedValidator` + `createBrandedTransform`                                              | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| Distinct IDs without `Num`                   | `Brand<string \| number, "CustomerId">` vs `Brand<..., "OrderId">` (cross-comparison is TS2367)                      | `tsc`                                                                                                                         |
| `Data.Time` (`UTCTime`, `LocalTime`, `Day`)  | Distinct branded ISO/epoch types (`UtcTimestamp`, `PlainDate`, `LocalDateTime`) or `Temporal`                        | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| `Natural` & bounded `CartQty` + error ADT    | Branded `number` + integer/range smart constructor + literal error union                                             | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| Units (`Seconds`, `Milliseconds`)            | Distinct branded numbers + explicit `toMilliseconds` / `toSeconds` + `sleepMs`                                       | `tsc`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                          |
| No partial `fromJust` / `head` / `!!`        | No `!` operator; indexing returns `T \| undefined`                                                                   | `noUncheckedIndexedAccess`, ESLint `no-non-null-assertion`                                                                    |
| Top-level type signatures                    | Explicit parameter & return types on exported functions                                                              | ESLint `explicit-module-boundary-types`                                                                                       |
| No TS `enum` pitfalls                        | Literal & discriminated unions only                                                                                  | `erasableSyntaxOnly`, ESLint `no-restricted-syntax`                                                                           |
| QuickCheck / Hedgehog property tests         | `fast-check` + Vitest (`expectTypeOf` for type-level tests, example & boundary tests for scenarios)                  | `vitest run`, [CODING_STANDARDS.md](../CODING_STANDARDS.md)                                                                   |

---

## 1. Atomic Records & Explicit Optionality

Group fields that must stay consistent together; separate unrelated data. In idiomatic TypeScript, use `T | undefined` instead of a `Maybe` wrapper class—`strictNullChecks`, `exactOptionalPropertyTypes`, and `strict-boolean-expressions` force callers to handle absence explicitly.

```ts
export type PersonalName = {
  readonly firstName: string;
  readonly middleInitial: string | undefined;
  readonly lastName: string;
};

export type PostalAddress = {
  readonly address1: string;
  readonly address2: string;
  readonly city: string;
  readonly state: StateCode;
  readonly zipCode: ZipCode;
};
```

## 2. Opaque Branded Types, Smart Constructors & System Boundaries

TypeScript is **structurally typed**, so `type EmailAddress = string` gives zero type safety. `Brand<T, Tag>` from [`src/shared/brand.ts`](../src/shared/brand.ts) attaches an unexported `unique symbol` phantom property:

- **Zero runtime cost**: at runtime it is a plain string or number.
- **Cannot be forged**: external code cannot access the private symbol, and ESLint bans `as` casts outside `src/shared/brand.ts`.
- **Ergonomic reads**: because `Brand<string, "EmailAddress">` extends `string`, reading/logging works without unwrap boilerplate, while passing a plain `string` or `ZipCode` where `EmailAddress` is expected fails to compile.

```ts
import { z } from "zod";
import { createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";

export type EmailAddress = Brand<string, "EmailAddress">;
export type EmailAddressError = "INVALID_FORMAT";

const emailSchema = z.email();

export const createEmailAddress = createBrandedValidator<string, "EmailAddress", EmailAddressError>(
  (raw) => {
    const trimmed = raw.trim().toLowerCase();
    return emailSchema.safeParse(trimmed).success ? ok(trimmed) : err("INVALID_FORMAT");
  },
);

// System boundary delegates validation to the domain smart constructor:
export function handleFormSubmit(rawInput: string): Result<EmailAddress, EmailAddressError> {
  return createEmailAddress(rawInput);
}
```

For full request/payload parsing at HTTP, CLI, or DB boundaries, parse `unknown` with Zod first and pipe through domain smart constructors (or `.transform` / `.refine`) so invalid data never enters the domain layer.

## 3. Making Illegal States Unrepresentable

Avoid independent optional fields when a business rule links them.

```ts
// Bad: allows both undefined
type BadContact = {
  readonly name: PersonalName;
  readonly email: EmailContactInfo | undefined;
  readonly postal: PostalContactInfo | undefined;
};

// Good: illegal "neither" state cannot be constructed
export type ContactInfo =
  | { readonly kind: "emailOnly"; readonly email: EmailContactInfo }
  | { readonly kind: "postOnly"; readonly postal: PostalContactInfo }
  | {
      readonly kind: "emailAndPost";
      readonly email: EmailContactInfo;
      readonly postal: PostalContactInfo;
    };
```

## 4. Discovering Concepts, Exhaustiveness & Non-Empty Invariants

Unify peer lists into a single discriminated union so adding a variant breaks every `switch` that forgets to handle it (`@typescript-eslint/switch-exhaustiveness-check` forbids even a catch-all `default:` on an exhaustive union).

```ts
export type ContactMethod =
  | { readonly kind: "email"; readonly value: EmailContactInfo }
  | { readonly kind: "postal"; readonly value: PostalContactInfo }
  | { readonly kind: "homePhone"; readonly value: PhoneContactInfo }
  | { readonly kind: "workPhone"; readonly value: PhoneContactInfo };

export function formatContactMethod(method: ContactMethod): string {
  switch (method.kind) {
    case "email":
      return `Email: ${method.value.email}`;
    case "postal":
      return `Postal: ${method.value.address.city}`;
    case "homePhone":
      return `Home Phone: ${method.value.number}`;
    case "workPhone":
      return `Work Phone: ${method.value.number}`;
  }
}
```

Enforce "at least one" with either `NonEmptyArray<T>` (`readonly [T, ...T[]]`) or explicit domain roles:

```ts
import type { NonEmptyArray } from "../shared/non-empty";

// Option 1: NonEmptyArray
export type ContactWithList = {
  readonly name: PersonalName;
  readonly methods: NonEmptyArray<ContactMethod>;
};

// Option 2: Primary / secondary domain roles
export type ContactWithPrimary = {
  readonly name: PersonalName;
  readonly primaryMethod: ContactMethod;
  readonly secondaryMethods: readonly ContactMethod[];
};
```

## 5. Explicit State Machines & Replacing Booleans

TypeScript naturally avoids Haskell's `-Wpartial-fields` problem when each state is its own `readonly` object type inside a discriminated union: fields on `PaidCart` are only accessible after narrowing `cart.status === "paid"`.

```ts
import type { NonEmptyArray } from "../shared/non-empty";

export type EmptyCart = { readonly status: "empty" };
export type ActiveCart = {
  readonly status: "active";
  readonly unpaidItems: NonEmptyArray<string>;
};
export type PaidCart = {
  readonly status: "paid";
  readonly paidItems: NonEmptyArray<string>;
  readonly payment: number;
};

export type ShoppingCart = EmptyCart | ActiveCart | PaidCart;

// Centralized transition: accepts and returns the entire state machine
export function makePayment(cart: ShoppingCart, amount: number): ShoppingCart {
  switch (cart.status) {
    case "empty":
    case "paid":
      return cart;
    case "active":
      return { status: "paid", paidItems: cart.unpaidItems, payment: amount };
  }
}

// Supporting function: accepts only the single valid state
export function formatPaymentReport(paidCarts: readonly PaidCart[]): readonly string[] {
  return paidCarts.map(
    (cart) => `Paid ${String(cart.payment)} for ${String(cart.paidItems.length)} items`,
  );
}
```

Replace boolean flags like `isEmailVerified: boolean` the same way:

```ts
export type UnverifiedEmail = {
  readonly status: "unverified";
  readonly email: EmailAddress;
};

export type VerifiedEmail = {
  readonly status: "verified";
  readonly email: EmailAddress;
  readonly verifiedAt: UtcTimestamp;
};

export type EmailContactInfo = UnverifiedEmail | VerifiedEmail;
```

When invalid input must be retained rather than rejected, model static validity with a union:

```ts
export type EmailStatus =
  | { readonly status: "valid"; readonly email: EmailAddress }
  | { readonly status: "invalid"; readonly raw: string };
```

## 6. Constrained Strings & Shared Validation Factories

Instead of a Haskell `WrappedString` typeclass, share canonicalization and length checking with a higher-order factory built on `createBrandedValidator`:

```ts
import { createBrandedTransform, createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";

export type ConstrainedStringError = "EMPTY" | "TOO_LONG";

function singleLineTrimmed(input: string): string {
  return input.replace(/\r?\n/g, " ").trim();
}

export function createConstrainedString<Tag extends string>(
  maxLength: number,
): (raw: string) => Result<Brand<string, Tag>, ConstrainedStringError> {
  return createBrandedValidator<string, Tag, ConstrainedStringError>((raw) => {
    const cleaned = singleLineTrimmed(raw);
    if (cleaned.length === 0) return err("EMPTY");
    if (cleaned.length > maxLength) return err("TOO_LONG");
    return ok(cleaned);
  });
}

export type String50 = Brand<string, "String50">;
export type String100 = Brand<string, "String100">;

export const createString50 = createConstrainedString<"String50">(50);
export const createString100 = createConstrainedString<"String100">(100);
export const truncateTo100 = createBrandedTransform<string, string, "String100">((raw) =>
  singleLineTrimmed(raw).slice(0, 100),
);
```

Because `String50` and `String100` are both branded `string`s, comparing or formatting them works cleanly without losing compile-time assignment safety (`String100` cannot be passed where `String50` is required).

## 7. Non-String Primitives, Bounds, Time & Units

### Distinct IDs

```ts
export type CustomerId = Brand<string, "CustomerId">;
export type OrderId = Brand<string, "OrderId">;
// customerId === orderId  -> TS2367: This comparison appears to be unintentional
// Passing OrderId where CustomerId is expected -> compile error
```

Prefer `string` (UUID/ULID) IDs when possible so accidental arithmetic (`id + 1`) is also impossible. For numeric IDs, `orderId + 1` widens to plain `number` and cannot be passed back as `OrderId`.

### Bounded Numbers with Error Unions

```ts
export type CartQty = Brand<number, "CartQty">;
export type CartQtyError = "NOT_INTEGER" | "TOO_SMALL" | "TOO_LARGE";

export const createCartQty = createBrandedValidator<number, "CartQty", CartQtyError>((n) => {
  if (!Number.isInteger(n)) return err("NOT_INTEGER");
  if (n < 1) return err("TOO_SMALL");
  if (n > 99) return err("TOO_LARGE");
  return ok(n);
});

export function incrementCartQty(qty: CartQty): Result<CartQty, CartQtyError> {
  return createCartQty(qty + 1);
}
```

### Time Separation

Avoid passing ambiguous `Date` instances across domain boundaries when UTC vs calendar date vs local wall-clock time matters. Use distinct branded types (e.g. `UtcTimestamp = Brand<string, "UtcTimestamp">`, `PlainDate = Brand<string, "PlainDate">`, `LocalDateTime = Brand<string, "LocalDateTime">`) or `Temporal` types (`Temporal.Instant`, `Temporal.PlainDate`, `Temporal.ZonedDateTime`).

### Physical Units

```ts
export type Seconds = Brand<number, "Seconds">;
export type Milliseconds = Brand<number, "Milliseconds">;

export const toMilliseconds = createBrandedTransform<Seconds, number, "Milliseconds">(
  (s) => s * 1000,
);
export const toSeconds = createBrandedTransform<Milliseconds, number, "Seconds">((ms) => ms / 1000);

export function sleepMs(duration: Milliseconds): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, duration);
  });
}
```

## 8. Cross-Cutting Guidelines

- **Iterative fearless refactoring**: Start with simple discriminated unions and records. As requirements sharpen, promote fields to per-state records or opaque brands and let `pnpm check` (`tsc` + `eslint`) pinpoint every affected branch.
- **`T | undefined` vs `Result<T, E>`**: Use `T | undefined` when there is a single obvious absence; use `Result<T, E>` with a typed error union when callers need to distinguish or explain failure reasons.
- **When to brand**: Brand values with validation rules, distinct identity, numeric bounds, or physical units. Leave free-form prose and ephemeral local variables as plain primitives.

## 9. Testing Type-Driven Code

Types eliminate whole classes of invalid states; tests verify the remaining behaviour and runtime boundaries. Mix testing styles freely based on what a module actually claims:

- **Property-based tests (`fast-check`)** where a universal law holds (smart-constructor boundaries, canonicalization idempotence, round-trips, arbitrary state-machine transition sequences). Skip them for trivial glue.
- **Example-based & integration tests** for concrete business rules, boundary parsers (Zod), and regressions.
- **Type-level tests (`expectTypeOf`)** when a compile-time restriction itself is the guarantee.

```ts
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

describe("createCartQty boundary", () => {
  it("accepts any number iff it is an integer in [1, 99]", async () => {
    await fc.assert(
      fc.property(fc.double({ noDefaultInfinity: false, noNaN: false }), (n) => {
        const result = createCartQty(n);
        const shouldBeValid = Number.isInteger(n) && n >= 1 && n <= 99;
        expect(result.ok).toBe(shouldBeValid);
      }),
    );
  });
});
```
