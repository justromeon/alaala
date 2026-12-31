# PostgreSQL, Drizzle ORM, and Postgres-Backed Reminder Worker

Alaala uses PostgreSQL with Drizzle ORM for persistence and stores scheduled **Occasion Reminder** dispatches in Postgres itself, processed by a polling worker, rather than adding Redis/BullMQ. A unique constraint on `(occasion_id, occurrence_year, recipient_member_id)` guarantees idempotent at-most-once email delivery inside the same database transaction boundary as Occasion and Friendship state.

## Considered Options

- **Redis + BullMQ**: Rejected to avoid operating a second stateful data store and cross-store consistency bugs when Postgres easily handles Alaala's low-volume scheduled reminder workload.
- **Prisma**: Rejected in favor of Drizzle's SQL-first, lightweight TypeScript types and zero generated-client runtime overhead.
