import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { MemberSummary } from "../application/friendship";
import type {
  RsvpOccasionSummary,
  RsvpPageView,
  RsvpService,
  RsvpTokenViewError,
} from "../application/rsvp";
import type { OccasionLinks, SafeHttpUrl } from "../domain/occasion";
import type { RsvpBreakdown, RsvpResponse } from "../domain/rsvp";
import { escapeHtml } from "../shared/html";
import type { SessionAuth } from "./auth-context";
import {
  apiErrorBody,
  jsonApiErrorContent,
  jsonValidationErrorContent,
  memberSummarySchema,
  validationErrorBody,
} from "./responses";

const rsvpRespondedEntrySchema = z
  .object({
    member: memberSummarySchema,
    respondedAt: z.string(),
  })
  .openapi("RsvpRespondedEntry");

const rsvpPendingEntrySchema = z
  .object({
    member: memberSummarySchema,
  })
  .openapi("RsvpPendingEntry");

const rsvpBreakdownCountsSchema = z
  .object({
    going: z.number().int(),
    notGoing: z.number().int(),
    pending: z.number().int(),
    total: z.number().int(),
  })
  .openapi("RsvpBreakdownCounts");

const rsvpBreakdownSchema = z
  .object({
    occasionId: z.string(),
    occurrenceYear: z.number().int(),
    occurrenceDate: z.string(),
    counts: rsvpBreakdownCountsSchema,
    going: z.array(rsvpRespondedEntrySchema),
    notGoing: z.array(rsvpRespondedEntrySchema),
    pending: z.array(rsvpPendingEntrySchema),
  })
  .openapi("RsvpBreakdown");

const rsvpBreakdownEnvelopeSchema = z
  .object({
    breakdown: rsvpBreakdownSchema,
  })
  .openapi("RsvpBreakdownEnvelope");

const rsvpBreakdownParamsSchema = z.object({
  occasionId: z.string(),
});

const rsvpBreakdownQuerySchema = z.object({
  occurrenceYear: z.string().optional(),
});

const getHostRsvpBreakdownRoute = createRoute({
  method: "get",
  path: "/api/occasions/{occasionId}/rsvps",
  tags: ["Occasions"],
  summary:
    "Fetch the host-only RSVP breakdown (Going, Not Going, Pending) for an Occasion occurrence",
  request: {
    params: rsvpBreakdownParamsSchema,
    query: rsvpBreakdownQuerySchema,
  },
  responses: {
    200: {
      description: "Host-only RSVP breakdown for the requested occurrence",
      content: {
        "application/json": {
          schema: rsvpBreakdownEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid occasionId or occurrenceYear",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only the host of this Occasion can view its RSVP breakdown",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Occasion not found",
      content: jsonApiErrorContent,
    },
  },
});

function serializeMemberSummary(member: MemberSummary): z.infer<typeof memberSummarySchema> {
  return {
    id: member.id,
    handle: member.handle,
    displayName: member.displayName,
  };
}

function serializeRsvpBreakdown(breakdown: RsvpBreakdown): z.infer<typeof rsvpBreakdownSchema> {
  return {
    occasionId: breakdown.occasionId,
    occurrenceYear: breakdown.occurrenceYear,
    occurrenceDate: breakdown.occurrenceDate,
    counts: {
      going: breakdown.counts.going,
      notGoing: breakdown.counts.notGoing,
      pending: breakdown.counts.pending,
      total: breakdown.counts.total,
    },
    going: breakdown.going.map((entry) => ({
      member: serializeMemberSummary(entry.member),
      respondedAt: entry.respondedAt,
    })),
    notGoing: breakdown.notGoing.map((entry) => ({
      member: serializeMemberSummary(entry.member),
      respondedAt: entry.respondedAt,
    })),
    pending: breakdown.pending.map((entry) => ({
      member: serializeMemberSummary(entry.member),
    })),
  };
}

function applyRsvpResponseHeaders(c: Context): void {
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
}

function renderRsvpDocument(title: string, bodyContent: string): string {
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)} — Alaala</title>`,
    "<style>",
    "body{font-family:Georgia,serif;background:#faf7f2;color:#2c2620;margin:0;padding:2rem 1rem;}",
    "main{max-width:36rem;margin:0 auto;background:#fffdf9;border:1px solid #e6dfd5;border-radius:12px;padding:2rem;box-shadow:0 2px 10px rgba(44,38,32,0.05);}",
    "h1{margin-top:0;font-size:1.6rem;line-height:1.25;}",
    ".meta{color:#6b5f52;font-size:0.95rem;}",
    ".banner{padding:0.75rem 1rem;border-radius:8px;margin:1rem 0;background:#eef5ee;border:1px solid #c5dec5;}",
    ".banner-error{background:#fdf0ee;border-color:#e5b9b2;}",
    ".actions{display:flex;gap:0.75rem;margin-top:1.25rem;}",
    "button{font:inherit;padding:0.65rem 1.25rem;border-radius:8px;border:1px solid #2c2620;background:#fffdf9;color:#2c2620;cursor:pointer;}",
    'button[aria-pressed="true"]{background:#2c2620;color:#fffdf9;}',
    "ul{padding-left:1.25rem;}",
    "a{color:#5c4632;}",
    "</style>",
    "</head>",
    `<body><main>${bodyContent}</main></body>`,
    "</html>",
  ].join("");
}

function formatResponseLabel(response: RsvpResponse): string {
  switch (response) {
    case "going":
      return "Going";
    case "not_going":
      return "Not Going";
  }
}

function formatOccasionDateDisplay(occasion: RsvpOccasionSummary): string {
  if (occasion.localTime !== undefined) {
    return `${occasion.occurrenceDate} at ${occasion.localTime} (${occasion.hostTimezone})`;
  }
  return `${occasion.occurrenceDate} (${occasion.hostTimezone})`;
}

function collectLinkEntries(
  links: OccasionLinks,
): readonly { readonly label: string; readonly url: SafeHttpUrl }[] {
  const entries: { readonly label: string; readonly url: SafeHttpUrl }[] = [];
  if (links.facebookUrl !== undefined) {
    entries.push({ label: "Facebook", url: links.facebookUrl });
  }
  if (links.websiteUrl !== undefined) {
    entries.push({ label: "Website", url: links.websiteUrl });
  }
  if (links.googleMapsUrl !== undefined) {
    entries.push({ label: "Google Maps", url: links.googleMapsUrl });
  }
  if (links.externalSignupUrl !== undefined) {
    entries.push({ label: "External signup", url: links.externalSignupUrl });
  }
  return entries;
}

function renderLinksSection(links: OccasionLinks): string | undefined {
  const entries = collectLinkEntries(links);
  if (entries.length === 0) {
    return undefined;
  }
  const items = entries
    .map(
      (entry) =>
        `<li>${escapeHtml(entry.label)}: <a href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(entry.url)}</a></li>`,
    )
    .join("");
  return `<section aria-label="Occasion links"><h2>Links</h2><ul>${items}</ul></section>`;
}

function renderCurrentResponseLine(currentResponse: RsvpResponse | undefined): string {
  if (currentResponse === undefined) {
    return "<p><strong>Current response:</strong> Not yet responded</p>";
  }
  return `<p><strong>Current response:</strong> ${escapeHtml(formatResponseLabel(currentResponse))}</p>`;
}

function renderInteractiveRsvpPage(params: {
  readonly view: RsvpPageView;
  readonly token: string;
  readonly banner?: { readonly kind: "saved" | "error"; readonly text: string };
}): string {
  const { view, token, banner } = params;
  const { occasion, recipient, currentResponse } = view;
  const dateDisplay = formatOccasionDateDisplay(occasion);
  const escapedToken = escapeHtml(token);

  const parts: string[] = [
    `<p class="meta">Hi ${escapeHtml(recipient.displayName)} — invitation from <strong>${escapeHtml(occasion.host.displayName)}</strong> (@${escapeHtml(occasion.host.handle)})</p>`,
    `<h1>${escapeHtml(occasion.title)}</h1>`,
    `<p class="meta"><strong>Date:</strong> ${escapeHtml(dateDisplay)}</p>`,
  ];

  if (banner !== undefined) {
    const cssClass = banner.kind === "error" ? "banner banner-error" : "banner";
    parts.push(`<p class="${cssClass}" role="status">${escapeHtml(banner.text)}</p>`);
  }

  if (occasion.message !== undefined) {
    parts.push(`<p>${escapeHtml(occasion.message).replaceAll("\n", "<br>")}</p>`);
  }

  const linksHtml = renderLinksSection(occasion.links);
  if (linksHtml !== undefined) {
    parts.push(linksHtml);
  }

  parts.push(renderCurrentResponseLine(currentResponse));
  parts.push(
    `<form method="post" action="/rsvp">` +
      `<input type="hidden" name="token" value="${escapedToken}" />` +
      `<div class="actions">` +
      `<button type="submit" name="response" value="going" aria-pressed="${currentResponse === "going" ? "true" : "false"}">Going</button>` +
      `<button type="submit" name="response" value="not_going" aria-pressed="${currentResponse === "not_going" ? "true" : "false"}">Not Going</button>` +
      `</div>` +
      `</form>`,
  );

  return renderRsvpDocument(`RSVP: ${occasion.title}`, parts.join(""));
}

type RsvpStatusPage = {
  readonly status: 400 | 403 | 404 | 410 | 503;
  readonly html: string;
};

function renderTokenErrorPage(error: RsvpTokenViewError): RsvpStatusPage {
  switch (error.kind) {
    case "RSVP_UNCONFIGURED":
      return {
        status: 503,
        html: renderRsvpDocument(
          "RSVP unavailable",
          "<h1>RSVP unavailable</h1><p>Signed RSVP confirmation is not configured on this server.</p>",
        ),
      };
    case "INVALID_TOKEN":
      return {
        status: 400,
        html: renderRsvpDocument(
          "Invalid RSVP link",
          "<h1>Invalid RSVP link</h1><p>This RSVP link is invalid or tampered with. Open the original link from your Occasion Reminder email and try again.</p>",
        ),
      };
    case "OCCASION_NOT_FOUND":
    case "RECIPIENT_NOT_FOUND":
      return {
        status: 404,
        html: renderRsvpDocument(
          "Occasion not found",
          "<h1>Occasion not found</h1><p>This Occasion is no longer available.</p>",
        ),
      };
    case "NOT_INVITED":
      return {
        status: 403,
        html: renderRsvpDocument(
          "RSVP unavailable",
          "<h1>RSVP unavailable</h1><p>You are no longer invited to this Occasion.</p>",
        ),
      };
    case "OCCASION_CANCELLED":
      return {
        status: 410,
        html: renderRsvpDocument(
          `Cancelled: ${error.occasionTitle}`,
          `<h1>${escapeHtml(error.occasionTitle)}</h1>` +
            `<p class="meta">Hosted by <strong>${escapeHtml(error.host.displayName)}</strong> (@${escapeHtml(error.host.handle)}) — ${escapeHtml(error.occurrenceDate)}</p>` +
            `<p class="banner banner-error">This Occasion has been cancelled. RSVPs are closed.</p>`,
        ),
      };
    case "INVALID_OCCURRENCE":
      return {
        status: 410,
        html: renderRsvpDocument(
          `RSVP closed: ${error.occasionTitle}`,
          `<h1>${escapeHtml(error.occasionTitle)}</h1>` +
            `<p class="meta">Hosted by <strong>${escapeHtml(error.host.displayName)}</strong> (@${escapeHtml(error.host.handle)})</p>` +
            `<p class="banner banner-error">This RSVP link is no longer valid for the Occasion's current schedule.</p>`,
        ),
      };
    case "RSVP_EXPIRED":
      return {
        status: 410,
        html: renderRsvpDocument(
          `RSVP closed: ${error.occasionTitle}`,
          `<h1>${escapeHtml(error.occasionTitle)}</h1>` +
            `<p class="meta">Hosted by <strong>${escapeHtml(error.host.displayName)}</strong> (@${escapeHtml(error.host.handle)})</p>` +
            `<p class="banner banner-error">This RSVP link has expired. The Occasion date (${escapeHtml(error.occurrenceDate)}) has already passed.</p>`,
        ),
      };
  }
}

async function parseRsvpFormBody(
  c: Context,
): Promise<{ readonly token: string; readonly response: string } | undefined> {
  try {
    const formBody = await c.req.parseBody();
    const token = typeof formBody["token"] === "string" ? formBody["token"] : "";
    const response = typeof formBody["response"] === "string" ? formBody["response"] : "";
    return { token, response };
  } catch {
    return undefined;
  }
}

function registerSignedRsvpPageRoutes(app: OpenAPIHono, rsvpService: RsvpService): void {
  // Prefetcher-safe signed RSVP routes (ADR-0003: GET renders without mutating, POST records or updates RSVP).
  app.get("/rsvp", async (c) => {
    applyRsvpResponseHeaders(c);
    const rawToken = c.req.query("token") ?? "";
    const result = await rsvpService.viewSignedRsvp(rawToken);
    if (!result.ok) {
      const errorPage = renderTokenErrorPage(result.error);
      return c.html(errorPage.html, errorPage.status);
    }

    return c.html(renderInteractiveRsvpPage({ view: result.value, token: rawToken }), 200);
  });

  app.post("/rsvp", async (c) => {
    applyRsvpResponseHeaders(c);
    const parsedForm = await parseRsvpFormBody(c);
    if (parsedForm === undefined) {
      return c.html(
        renderRsvpDocument(
          "Invalid RSVP submission",
          "<h1>Invalid RSVP submission</h1><p>We could not read your RSVP submission. Open the link from your Occasion Reminder email and try again.</p>",
        ),
        400,
      );
    }

    const result = await rsvpService.submitSignedRsvp(parsedForm.token, parsedForm.response);
    if (!result.ok) {
      if (result.error.kind === "INVALID_RESPONSE") {
        return c.html(
          renderInteractiveRsvpPage({
            view: result.error.page,
            token: parsedForm.token,
            banner: { kind: "error", text: "Please choose Going or Not Going." },
          }),
          400,
        );
      }
      const errorPage = renderTokenErrorPage(result.error);
      return c.html(errorPage.html, errorPage.status);
    }

    const label = formatResponseLabel(result.value.currentResponse);
    return c.html(
      renderInteractiveRsvpPage({
        view: result.value,
        token: parsedForm.token,
        banner: { kind: "saved", text: `Your RSVP has been saved: ${label}.` },
      }),
      200,
    );
  });
}

function registerHostRsvpBreakdownRoute(
  app: OpenAPIHono,
  rsvpService: RsvpService,
  sessionAuth: SessionAuth,
): void {
  app.use("/api/occasions/:occasionId/rsvps", sessionAuth.requireAuthMiddleware);

  app.openapi(getHostRsvpBreakdownRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const { occurrenceYear } = c.req.valid("query");
    const result = await rsvpService.getHostRsvpBreakdown(actor.id, occasionId, occurrenceYear);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "INVALID_OCCURRENCE_YEAR":
          return c.json(
            validationErrorBody([{ field: "occurrenceYear", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "FORBIDDEN":
          return c.json(
            apiErrorBody(
              "FORBIDDEN",
              "Only the host of this Occasion can view its RSVP breakdown.",
            ),
            403,
          );
      }
    }

    return c.json({ breakdown: serializeRsvpBreakdown(result.value) }, 200);
  });
}

export function registerRsvpRoutes(
  app: OpenAPIHono,
  rsvpService: RsvpService,
  sessionAuth: SessionAuth,
): void {
  registerSignedRsvpPageRoutes(app, rsvpService);
  registerHostRsvpBreakdownRoute(app, rsvpService, sessionAuth);
}
