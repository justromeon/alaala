# Bucketed Presigned S3 GET URLs and Versioned Object Keys

**Memory** images are stored in a private S3-compatible bucket under versioned keys (`memories/<authorId>/<recipientId>/<imageId>.webp`) and delivered via short-lived presigned S3 `GET` URLs rather than streaming bytes through Node.js. To preserve browser caching across page reloads, signing timestamps are quantized to fixed 15-minute buckets with a 30-minute TTL (guaranteeing at least 15 minutes of remaining validity and identical URLs within each bucket), using separate `S3_INTERNAL_ENDPOINT` (server uploads/deletes) and `S3_PUBLIC_ENDPOINT` (browser-facing SigV4 signing) configuration.

## Considered Options

- **Authenticated API proxy stream**: Considered for instant revocation on Hide/Unfriend and simpler local MinIO wiring, but dropped in favor of offloading media egress from Node.js using the industry-standard bucketed presigned URL pattern.
- **Unbucketed presigned URLs**: Rejected because generating a fresh `X-Amz-Date` on every request busts browser caches on every Gallery reload.
- **Overwriting a single deterministic key in place**: Rejected because in-place overwrites break immutable caching and risk corrupting the previous image if a replacement fails mid-flight.

## Consequences

- After a recipient hides a **Memory** or unfriends its author, a previously issued presigned URL remains readable until its bucketed TTL expires (up to 30 minutes).
- Uploads still pass through the Hono API (`PUT /api/friendships/:friendId/memory`) for magic-byte validation, `sharp` WebP resizing, EXIF stripping, and atomic key swap.
