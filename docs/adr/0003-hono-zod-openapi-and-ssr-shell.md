# Hono with Zod OpenAPI and Server-Rendered Thin Web Shell

The HTTP layer uses Hono on Node.js (`@hono/node-server`) with `@hono/zod-openapi` + Scalar API docs for the headless JSON API (`/api/*`), and Hono JSX server-rendered HTML for the thin web shell (Gallery showcase, basic forms, and prefetcher-safe `GET` + `POST` RSVP confirmation pages). This keeps the codebase in a single Node.js TypeScript runtime with zero separate SPA build or CORS setup while preserving a clean, documented headless API contract.

## Considered Options

- **Express / Fastify + separate React SPA**: Rejected because maintaining a separate frontend build and state layer would dilute focus on backend TypeScript craftsmanship.
- **JSON-only API without HTML routes**: Rejected because email RSVP links require a human-friendly, prefetcher-safe confirmation page (`GET` renders, `POST` mutates).
