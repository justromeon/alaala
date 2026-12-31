/**
 * A readonly list guaranteed at the type level to contain at least one element
 * (Haskell's `Data.List.NonEmpty`).
 */
export type NonEmptyArray<T> = readonly [T, ...T[]];

export function isNonEmpty<T>(items: readonly T[]): items is NonEmptyArray<T> {
  return items.length > 0;
}

export function nonEmpty<T>(head: T, ...tail: readonly T[]): NonEmptyArray<T> {
  return [head, ...tail];
}

export function fromArray<T>(items: readonly T[]): NonEmptyArray<T> | undefined {
  return isNonEmpty(items) ? items : undefined;
}

export function mapNonEmpty<T, U>(
  items: NonEmptyArray<T>,
  fn: (item: T, index: number) => U,
): NonEmptyArray<U> {
  const [head, ...tail] = items;
  return [fn(head, 0), ...tail.map((item, index) => fn(item, index + 1))];
}
