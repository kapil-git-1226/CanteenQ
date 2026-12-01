# ADR 0005: Toolchain and version pins

Status: accepted (Phase 0).

## Decision

Exact versions are pinned in every `package.json` (`save-exact=true`) and in `package-lock.json`.

| Area               | Pin                                                                                | Reason                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Node.js            | 22.x LTS, developed on 22.11.0 (`.nvmrc`), Docker images `node:22.11.0-alpine3.20` | Matches the host used for development.                                                  |
| TypeScript         | 5.9.3                                                                              | `typescript-eslint` 8.74 supports `>=4.8.4 <6.1.0`. TypeScript 7 is outside that range. |
| Vite / Vitest      | 6.4.6 / 3.2.7                                                                      | Vite 7 and 8 require Node `>=22.12`. The development host runs 22.11.0.                 |
| React              | 18.3.1                                                                             | The plan asks for React 18+. Staying on 18 avoids a major upgrade during bootstrap.     |
| ESLint             | 9.39.5 (flat config)                                                               | Compatible with the pinned typescript-eslint.                                           |
| MongoDB / RabbitMQ | `mongo:7.0.14`, `rabbitmq:3.13.7-management-alpine`                                | Pinned images.                                                                          |
| Tailwind           | 3.4.19                                                                             | Mature config model. Tokens map to CSS variables.                                       |

## Known issue

Some transitive dev dependencies (for example `eslint-visitor-keys@5`) declare `node >=22.13`.
`engine-strict` is therefore off, and npm prints `EBADENGINE` warnings on Node 22.11.0. Everything
builds and tests pass. Upgrading to the latest Node 22 LTS removes the warnings and allows newer
Vite versions later. Doing so is a version bump only.

## Consequences

Bump versions deliberately, one area at a time, with a green CI run.
