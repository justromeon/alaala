import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { assertNever } from "./assert-never";
import { createBrandedTransform, createBrandedValidator, type Brand } from "./brand";
import { fromArray, isNonEmpty, mapNonEmpty, nonEmpty, type NonEmptyArray } from "./non-empty";
import { andThen, err, mapError, mapResult, ok, unwrapOr, type Result } from "./result";

const asResult = <T, E>(r: Result<T, E>): Result<T, E> => r;

describe("Result", () => {
  it("satisfies identity, short-circuit, and fallback laws for arbitrary values", async () => {
    await fc.assert(
      fc.property(fc.anything(), fc.anything(), (value, fallback) => {
        const good = asResult<unknown, string>(ok(value));
        expect(mapResult(good, (v) => v)).toEqual(ok(value));
        expect(unwrapOr(good, fallback)).toBe(value);
      }),
    );

    await fc.assert(
      fc.property(fc.string(), fc.anything(), (error, fallback) => {
        const bad = asResult<number, string>(err(error));
        expect(mapResult(bad, (n) => n * 2)).toEqual(err(error));
        expect(andThen(bad, (n) => ok(n + 1))).toEqual(err(error));
        expect(mapError(bad, (e) => e.toUpperCase())).toEqual(err(error.toUpperCase()));
        expect(unwrapOr(bad, fallback)).toBe(fallback);
      }),
    );
  });

  it("chains ok values through andThen", () => {
    const good = asResult<number, string>(ok(21));

    expect(andThen(good, (n) => (n > 0 ? ok(n + 1) : err("non-positive")))).toEqual(ok(22));
  });
});

describe("Brand", () => {
  type CustomerId = Brand<number, "CustomerId">;
  type OrderId = Brand<number, "OrderId">;
  type CartQty = Brand<number, "CartQty">;
  type CartQtyError = "TOO_SMALL" | "TOO_LARGE" | "NOT_INTEGER";

  const createCustomerId = createBrandedTransform<number, number, "CustomerId">((n) => n);
  const createOrderId = createBrandedTransform<number, number, "OrderId">((n) => n);
  const createCartQty = createBrandedValidator<number, "CartQty", CartQtyError>((n) => {
    if (!Number.isInteger(n)) return err("NOT_INTEGER");
    if (n < 1) return err("TOO_SMALL");
    if (n > 99) return err("TOO_LARGE");
    return ok(n);
  });

  it("enforces exact integer bounds [1, 99] across arbitrary numbers", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: -50, max: 150 }),
          fc.double({ noDefaultInfinity: false, noNaN: false }),
        ),
        (n) => {
          const result = createCartQty(n);
          const expectedOk = Number.isInteger(n) && n >= 1 && n <= 99;
          expect(result.ok).toBe(expectedOk);
          if (result.ok) {
            expect(result.value).toBe(n);
          }
        },
      ),
    );
  });

  it("keeps distinct branded types incompatible at compile time", () => {
    const customerId = createCustomerId(42);
    const orderId = createOrderId(42);

    expectTypeOf(customerId).toEqualTypeOf<CustomerId>();
    expectTypeOf(orderId).toEqualTypeOf<OrderId>();
    expectTypeOf<CustomerId>().not.toEqualTypeOf<OrderId>();
    expectTypeOf<number>().not.toExtend<CartQty>();

    // Distinct brands remain plain primitives at runtime (zero runtime cost).
    expect(customerId).toBe(42);
    expect(orderId).toBe(42);
  });
});

describe("NonEmptyArray", () => {
  it("constructs from an array iff non-empty and preserves length/elements on map", async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer()), (items) => {
        const result = fromArray(items);
        expect(isNonEmpty(items)).toBe(items.length > 0);

        if (items.length === 0) {
          expect(result).toBeUndefined();
          return;
        }

        expect(result).toEqual(items);
        if (result !== undefined) {
          expectTypeOf(result).toEqualTypeOf<NonEmptyArray<number>>();
          const mapped = mapNonEmpty(result, (n, i) => n + i);
          expect(mapped).toEqual(items.map((n, i) => n + i));
          expect(mapped.length).toBe(items.length);
        }
      }),
    );

    const single = nonEmpty(10);
    expect(single[0]).toBe(10);
    expectTypeOf(single[0]).toEqualTypeOf<number>();
  });
});

describe("assertNever", () => {
  it("narrows exhaustive unions cleanly", () => {
    type ContactInfo =
      | { readonly kind: "email"; readonly email: string }
      | { readonly kind: "postal"; readonly postal: string };

    const format = (info: ContactInfo): string => {
      switch (info.kind) {
        case "email":
          return info.email;
        case "postal":
          return info.postal;
      }
    };

    expect(format({ kind: "email", email: "a@b.com" })).toBe("a@b.com");
    expectTypeOf(assertNever).toEqualTypeOf<(value: never, message?: string) => never>();
  });
});
