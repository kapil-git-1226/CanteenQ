# ADR 0006: Authentication, sessions and edge security

Status: accepted (Phase 1). Source: planning.md sections 1, 7 and 11 (Phase 1).

## Decisions

**Access tokens.** ES256 JWTs, 15 minute TTL. Claims: `sub`, `role`, `outletId` (staff), `tv`
(tokenVersion), `iss=canteenq-auth`, `aud=canteenq-api`, `jti`. Only the auth service holds the private
key. The gateway and every service hold the public key and verify signature, algorithm (ES256 only,
so `alg=none` and HS256 downgrades fail), issuer, audience and expiry. Tokens are held in browser
memory only, never in web storage.

**Refresh tokens.** Opaque, 256 random bits, stored as a SHA-256 hash, 7 days, delivered in an
`httpOnly`, `SameSite=Lax`, path-scoped (`/api/v1/auth`) cookie. `Secure` is forced when
`NODE_ENV=production`; `COOKIE_SECURE=false` exists for local plain HTTP only and is rejected in
production. Session records are kept 30 days past expiry (TTL on `purgeAt`) so late reuse of an old
token is still detected.

**Rotation and reuse detection.** Refresh consumes the presented token and inserts its successor in
one MongoDB transaction. The consume is a conditional atomic update, so exactly one concurrent caller
wins. A token that was already consumed is classified:

| Situation                                                   | Response                  | Effect                                                            |
| ----------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------- |
| Consumed within `REFRESH_REUSE_GRACE_SECONDS` (default 10s) | 409 `REFRESH_IN_PROGRESS` | Family kept. The winner's `Set-Cookie` is already in the browser. |
| Consumed earlier than the grace window                      | 401 `TOKEN_REUSED`        | Whole session family revoked.                                     |
| Revoked / expired / unknown                                 | 401                       | Cookie cleared.                                                   |

**Concurrent refresh policy.** The frontend shares one in-flight refresh per tab (single-flight),
serialises refreshes across tabs with the Web Locks API, and on 409 waits briefly and retries with the
cookie the winning request just set. Two tabs therefore never log each other out. Trade-off: a thief
who replays a stolen token within the grace window gets a 409, not a session, but is not detected until
the window passes. Setting the window to 0 makes every replay an immediate revoke.

**Blocking and role changes.** Block, unblock and role change bump `tokenVersion`; blocking also
revokes every refresh session in the same transaction. The auth service re-checks the live user on
`/me` and every admin route, so effect there is immediate. Other services receive stateless access
tokens that stay valid up to 15 minutes for reads (accepted staleness, documented). Mutations are
protected at the gateway: for every non-safe request it asks the auth service for the account's
current status and **fails closed** with 503 if it cannot get an answer.

**Service-to-service authentication.** Short-lived (60s) ES256 service tokens, one keypair per
service, `iss` = caller, `aud` = target service, `scope` from an allowlist. The receiver holds the
public keys of allowlisted callers only. Sent in `x-service-token`, never accepted from a client:
the gateway deletes that header and `x-user-*`, `x-auth*`, `x-internal-*` and similar on ingress.
Network position alone is never trusted.

**Internal routes.** Live under `/internal/*`, require a service token, and are never routed by the
gateway. The gateway proxies from an explicit route allowlist (`routes/table.ts`); anything not listed
is a gateway 404, so new internal endpoints cannot leak by accident.

**Public registration** always creates a `student`. The request schema is strict: `role`, `outletId`
and any other unknown key are rejected with 400, not ignored. Staff are created only by admins and are
bound to an outlet ID (format-validated; existence is checked against the catalog from Phase 2).

**Other controls.** bcrypt cost 12 (production refuses lower), passwords over 72 bytes rejected rather
than truncated, identical response and comparable timing for unknown email vs wrong password, blocked
status revealed only after the correct password, `Origin` allowlist on cookie-authenticated routes
(CSRF defence in depth), separate gateway rate limits for auth and general traffic, `Cache-Control:
no-store` on auth responses, no credential or token in logs (verified by test).

## Alternatives considered

| Option                                  | Why not                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| HS256 shared secret                     | Every verifier could mint tokens.                                                         |
| Opaque access tokens with introspection | Adds a synchronous hop to auth on every request.                                          |
| Refresh token in `localStorage`         | Readable by any XSS.                                                                      |
| Immediate family revoke on any reuse    | Logs users out when two tabs race.                                                        |
| Redis-backed deny list                  | Extra dependency; `tokenVersion` plus fail-closed mutation checks covers the requirement. |

## Deviations and known limitations

- `user.blocked` and `user.role_changed` events (planning.md section 6) are **not published yet**. Their
  consumers (notification socket disconnect, Phase 6) do not exist, and publishing a mandatory message
  nobody consumes would only produce unroutable returns. Revocation works today through `tokenVersion`
  and session revocation in the database.
- Gateway rate limiting uses an in-process store. With more than one gateway replica a Redis store is
  required (planning.md section 7).
- `ALLOWED_EMAIL_DOMAIN` is a suffix filter and not proof of ownership of the mailbox.
- Outlet IDs on staff are not yet validated against the catalog (arrives with Phase 2).
- Development key files are world-readable so containers with any UID can read the bind mount.
  Production keys must come from the platform secret store.
- `http-proxy-middleware` triggers Node's `DEP0060` deprecation warning (`util._extend`) at runtime.
  It is harmless and comes from the dependency.
