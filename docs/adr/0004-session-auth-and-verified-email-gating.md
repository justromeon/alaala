# Postgres-Backed Cookie Sessions and Verified-Email Gating

Authentication uses email + Argon2id password hashing with revocable Postgres-backed HTTP-only cookie sessions rather than stateless JWTs. A Member's email is modelled as an explicit `Unverified | Verified` state machine; unverified Members can sign in, but cannot send or receive **Occasion Reminders** until verified, preventing Alaala from being abused as an unverified email relay.

## Considered Options

- **Stateless JWT access tokens**: Rejected because revoking compromised sessions and supporting server-rendered thin-shell routes are simpler and safer with server-side HTTP-only sessions.
- **Allowing unverified accounts to trigger emails**: Rejected due to spam/abuse risk and bounced reminder delivery.
