function getStringProperty(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !(key in value)) {
    return undefined;
  }
  const prop: unknown = Reflect.get(value, key);
  return typeof prop === "string" ? prop : undefined;
}

export function extractPgErrorConstraint(error: unknown, pgCode: string): string | undefined {
  const directCode = getStringProperty(error, "code");
  if (directCode === pgCode) {
    return getStringProperty(error, "constraint");
  }

  if (typeof error === "object" && error !== null && "cause" in error) {
    const cause: unknown = Reflect.get(error, "cause");
    if (getStringProperty(cause, "code") === pgCode) {
      return getStringProperty(cause, "constraint");
    }
  }

  return undefined;
}

export function extractPgUniqueConstraint(error: unknown): string | undefined {
  return extractPgErrorConstraint(error, "23505");
}
