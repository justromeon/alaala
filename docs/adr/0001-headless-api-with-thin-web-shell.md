# Headless API-First Backend with a Thin Web Shell

Alaala is built as a headless API-first TypeScript backend (domain core, typed HTTP API with OpenAPI docs, and background reminder worker) paired with a minimal, replaceable web shell. This prioritizes backend craftsmanship—type-driven domain modelling, clean adapter seams, scheduling, and auth—while still providing a real visual Gallery demo and a proper human-facing RSVP confirmation page for email links.

## Considered Options

- **Strictly zero-UI headless API**: Rejected because email RSVP links need a human-friendly confirmation experience (not raw JSON) and a visual Gallery makes the portfolio project immediately demonstrable.
- **Full-stack monolith**: Rejected to avoid spending disproportionate time on complex frontend state and styling instead of backend depth.
