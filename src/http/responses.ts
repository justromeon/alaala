import { z } from "@hono/zod-openapi";

export const fieldErrorSchema = z.object({
  field: z.string(),
  code: z.string(),
});

export const validationErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.literal("VALIDATION_FAILED"),
      fields: z.array(fieldErrorSchema),
    }),
  })
  .openapi("ValidationErrorResponse");

export const memberSummarySchema = z
  .object({
    id: z.string(),
    handle: z.string(),
    displayName: z.string(),
  })
  .openapi("MemberSummary");

export const apiErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
    }),
  })
  .openapi("ApiErrorResponse");

export const jsonApiErrorContent = {
  "application/json": {
    schema: apiErrorResponseSchema,
  },
};

export const jsonValidationErrorContent = {
  "application/json": {
    schema: validationErrorResponseSchema,
  },
};

export function apiErrorBody(
  code: string,
  message: string,
): { readonly error: { readonly code: string; readonly message: string } } {
  return {
    error: {
      code,
      message,
    },
  };
}

export function validationErrorBody(
  fields: readonly { readonly field: string; readonly code: string }[],
): {
  readonly error: {
    readonly code: "VALIDATION_FAILED";
    readonly fields: { readonly field: string; readonly code: string }[];
  };
} {
  return {
    error: {
      code: "VALIDATION_FAILED" as const,
      fields: [...fields],
    },
  };
}
