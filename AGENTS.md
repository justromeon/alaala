# Agent Instructions

## Verification

Start PostgreSQL and MinIO (`docker compose up -d --wait postgres minio`) and run `pnpm check` before finishing any change.

## Architecture & Standards

- **Coding standards (judgement calls)**: Read [CODING_STANDARDS.md](./CODING_STANDARDS.md) when designing domain types, boundaries, tests, or reviewing diffs. Mechanical type and lint rules live in [tsconfig.json](./tsconfig.json) and [eslint.config.mjs](./eslint.config.mjs).
- **Type-driven design reference**: See [docs/designing-with-types.md](./docs/designing-with-types.md) for the idiomatic TypeScript patterns (smart constructors, opaque brands, discriminated-union state machines, boundary parsing with Zod).
- **Shared primitives**: Reuse `Result`, `Brand`, `NonEmptyArray`, and `assertNever` from `src/shared/`, and create opaque types with `createBrandedValidator` or `createBrandedTransform` (keeping `src/shared/brand.ts` as the sole branding cast seam).
- **Versions**: Install npm dependencies via `pnpm add` (followed by `pnpm peers check`) rather than hand-writing version strings, and verify latest stable tags for Docker images, runtimes, and GitHub Actions before pinning them.

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues on `justromeon/alaala` via `gh` (PRs as a request surface: off). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at repo root). See `docs/agents/domain.md`.
