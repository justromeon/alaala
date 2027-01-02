# Coding Standards

Mechanical rules (strict null checks, unchecked index access, exhaustive `switch`, banning `any`, `as`, `!`, `enum`, implicit boolean coercions, and nesting/complexity/function-size guardrails) are enforced by [tsconfig.json](./tsconfig.json) and [eslint.config.mjs](./eslint.config.mjs) via `pnpm check`. This document covers **design and modelling judgement calls** for code authors and `/code-review`.

For full Before/After TypeScript examples of each rule, see [docs/designing-with-types.md](./docs/designing-with-types.md).

## 1. Atomic Records & Explicit Optionality

- Group fields that must stay consistent together into small, cohesive `readonly` object types (`PersonalName`, `PostalAddress`); keep unrelated concerns separate.
- Model absent values with `T | undefined` (or optional properties under `exactOptionalPropertyTypes`). Never encode absence with sentinel values like `""`, `-1`, or `0`.

## 2. Selective Branding (No Primitive Obsession, No Over-Branding)

- Wrap primitives with `Brand<T, Tag>` (`src/shared/brand.ts`) when the value has:
  - Validation or canonicalization rules (`EmailAddress`, `ZipCode`, `StateCode`, `String50`).
  - Distinct domain identity that must not be mixed (`CustomerId` vs `OrderId`).
  - Numeric bounds (`CartQty`, `NonNegativeInt`).
  - Physical units (`Seconds`, `Milliseconds`).
- Leave unstructured free-form text and short-lived local intermediates as plain primitives.

## 3. Parse at System Boundaries, Keep Domain Logic Total

- Parse untrusted external input (`unknown` from HTTP bodies, JSON, env vars, forms, DB rows) once at the system boundary using Zod and/or domain smart constructors (`createBrandedValidator`), producing domain types or `Result<T, E>`.
- Domain functions accept already-validated types. Never duplicate boundary validation in UI/controller layers, and never silently truncate or repair invalid values in persistence layers.

## 4. Encapsulate Opaque Types Behind Their Module

- A domain value module exports its branded `type` and smart constructor(s) as the sole entry points for constructing valid instances.
- Share repeated string canonicalization/length rules through a small factory helper instead of copy-pasting per-type validators.

## 5. Make Illegal States Unrepresentable

- Replace independent optional fields governed by a joint invariant (e.g. "email, postal address, or both") with a **discriminated union** carrying a literal `kind` (or `status`) tag.
- Unify parallel collections of peer variants (e.g. separate `emails`, `postals`, `phones` arrays) into one discriminated union (`ContactMethod`) so adding a new variant triggers exhaustive `switch` errors everywhere it is handled.

## 6. Explicit State Machines Over Boolean Flags

- Replace boolean flags (`isEmailVerified`, `isPaid`, `isCancelled`) and `status` + nullable-field bags with a discriminated union of dedicated per-state `readonly` types (`UnverifiedEmail | VerifiedEmail`, `EmptyCart | ActiveCart | PaidCart`).
- Keep state-transition functions centralized: accept and return the full state-machine union (`ShoppingCart -> ... -> ShoppingCart`), deciding explicitly how each state responds to the event.
- Accept the narrow single-state type (`PaidCart`) in downstream supporting functions (reports, receipts, emails) that are only meaningful in that state.
- When invalid input must be retained rather than rejected, model static validity explicitly as a discriminated union (`ValidEmail | InvalidEmail`) instead of discarding or smuggling raw strings.

## 7. Non-Empty Invariants

- When a domain rule requires at least one item, type the field as `NonEmptyArray<T>` (`src/shared/non-empty.ts`) or decompose into explicit domain roles (`primaryContactMethod` + `secondaryContactMethods: readonly ContactMethod[]`).

## 8. Distinct Time Concepts & Physical Units

- Separate UTC instants, local calendar dates, and zoned datetimes at the type level (branded ISO types or `Temporal` types when used) rather than passing raw `Date` across domain boundaries where timezone semantics matter.
- Wrap durations and measurements in distinct branded types (`Seconds`, `Milliseconds`) with explicit conversion helpers (`toMilliseconds`, `toSeconds`) and unit-safe wrappers around raw platform APIs (`setTimeout`).

## 9. Choosing `T | undefined`, `Result<T, E>`, or `throw`

- **`T | undefined`**: single obvious absence where no explanation is needed (lookup miss, `fromArray([])`).
- **`Result<T, E>`** (`src/shared/result.ts`) with a literal/discriminated error union `E`: expected domain or validation failures where callers branch on or report why an operation failed.
- **`throw`**: unrecoverable programmer bugs (`assertNever`) and unexpected infrastructure failures only. Never throw for routine validation or business-rule rejections.

## 10. Immutability & Idiomatic Mainstream TypeScript

- Declare domain type properties `readonly` and collections `readonly T[]`. Return updated copies from transitions instead of mutating arguments.
- Keep code idiomatic for mainstream TypeScript teams: plain discriminated unions, `switch` narrowing, `Result<T, E>`, Zod at boundaries, and small focused module entry points (avoid giant re-export barrels and avoid `fp-ts`-style monadic DSLs).
- Refactor iteratively: start with the simplest accurate union or record and promote fields to per-state records or opaque brands as domain rules sharpen, letting `tsc` and ESLint guide every call site.

## 11. Testing Strategy

- Test observable behaviour through public module seams rather than coupling tests to internal implementation details.
- Use **property-based tests** (`fast-check`) selectively where genuine invariants exist: smart-constructor acceptance/rejection boundaries, canonicalization idempotence, round-trip/unit conversions, state-machine invariants (e.g. arbitrary event sequences never violate a domain rule), and collection invariants. Avoid writing property tests for trivial wiring where concrete examples communicate more clearly.
- Choose the right verification mix per module without rigid quotas:
  - **Example-based tests**: concrete domain scenarios, business edge cases, and bug regressions.
  - **Property-based tests** (`fast-check`): universal invariants and boundary laws.
  - **Type-level tests** (`expectTypeOf` in Vitest): compile-time guarantees (nominal brand incompatibility, illegal states rejected).
  - **Integration / contract tests**: real boundary parsing (Zod schemas, storage, HTTP/CLI handlers).

## 12. Infrastructure Lifecycle Seams

- **Single seam for stateful I/O clients**: Construct database pools and other stateful driver handles through one infrastructure factory (such as `createDatabaseClient`) so lifecycle invariants live in one place.
- **Handle background errors and drain on shutdown**: Attach `'error'` listeners to Node `EventEmitter` resources (such as `pg.Pool`) to route idle disconnects to logging or an injected handler, and make `close()`/`teardown()` idempotent while waiting until underlying sockets finish closing before resolving.
- **Exercise concurrent teardown**: Test stateful harnesses and client lifecycles with multiple concurrent connections so async close/teardown races surface deterministically instead of passing single-connection happy paths by coincidence.

## 13. Control Flow & Internal Decomposition

- **Flat control flow**: Prefer guard clauses and early returns so the primary path stays at the top indentation level.
- **Top-level module-private functions over inline factory bodies**: In service factories (`create*Service`), adapters (`create*Store`), and route registrars (`register*Routes`), define use cases and handlers as top-level module-private functions and wire them in a concise factory or registrar. This keeps bodies flat and scannable while preserving a small public module interface.
- **Cohesive internal seams, never shallow pass-throughs**: Split multi-phase routines along meaningful conceptual steps (input validation, database transaction, error mapping, response serialization) into unexported helpers with honest names. Keep helpers private to the module unless another module genuinely shares that seam — preserve deep modules rather than fragmenting logic into tiny pass-through wrappers or extra exported files to satisfy lint limits.
- **Thin `switch` dispatch**: Extract multi-step branch logic into named helpers so exhaustive `switch` statements stay readable as dispatch tables.
