[Back to README](../README.md) · [Deployment →](deployment.md)

# Development

## Prerequisites

| Tool    | Version     | Note                                                                                         |
| ------- | ----------- | -------------------------------------------------------------------------------------------- |
| Node.js | 24          | `devEngines` makes pnpm download Node 24 for project scripts even if the system Node differs |
| pnpm    | 11          | `packageManager` pins the version                                                            |
| Docker  | Compose v2+ | Local Postgres and Redis via `docker/compose.dev.yml`                                        |

`docker compose -f docker/compose.dev.yml up -d` starts Postgres 17 on `127.0.0.1:5433` and Redis 7 on `127.0.0.1:6380`, matching `.env.example`.

## Environment Variables

Configuration is parsed once by `src/infrastructure/config/env.ts` (zod). Empty values count as unset. On error the process exits and lists invalid keys with reasons, never values.

| Variable              | Required | Default                                  | Purpose                                                             |
| --------------------- | -------- | ---------------------------------------- | ------------------------------------------------------------------- |
| `NODE_ENV`            | no       | `development`                            | `development`, `test` or `production`                               |
| `LOG_LEVEL`           | no       | `debug` in development, `info` otherwise | `trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`        |
| `DATABASE_URL`        | yes      | —                                        | `postgres://` connection URL                                        |
| `REDIS_URL`           | yes      | —                                        | `redis://` or `rediss://` URL                                       |
| `HTTP_HOST`           | no       | `0.0.0.0`                                | HTTP bind address                                                   |
| `HTTP_PORT`           | no       | `3000`                                   | HTTP port                                                           |
| `PUBLIC_BASE_URL`     | no       | —                                        | Public HTTPS URL for tenant webhooks (used from the next milestone) |
| `APP_VERSION`         | no       | `dev`                                    | Build version; the git SHA in Docker                                |
| `SHUTDOWN_TIMEOUT_MS` | no       | `10000`                                  | Upper bound for graceful shutdown                                   |

Docker Compose also reads `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `HTTP_HOST_PORT`, `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`; see [Deployment](deployment.md).

## Processes

| Entry point                  | Role                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `src/apps/webhook-server.ts` | Postgres, Redis and Fastify with `/healthz` and `/readyz`; tenant webhooks come next |
| `src/apps/worker.ts`         | BullMQ workers; Foundation runs only the `system` queue (`ping` job)                 |
| `src/apps/migrate.ts`        | Applies migrations and exits with code 0 or 1                                        |

On `SIGTERM` or `SIGINT` each process closes its resources in reverse start order within `SHUTDOWN_TIMEOUT_MS`. An unhandled rejection or uncaught exception is logged at `fatal` and triggers shutdown with exit code 1.

## Logging and Redaction

Logs are JSON lines from pino on stdout: `{ level, time, service, version, msg, ...context }`. In development they are pretty-printed.

| Level             | Used for                                                                            |
| ----------------- | ----------------------------------------------------------------------------------- |
| `debug`           | Flow details: job active/completed, health probe requests, pool settings            |
| `info`            | Lifecycle: process starting/ready, config loaded, connections, migrations, shutdown |
| `warn`            | Degraded state: Redis reconnecting, readiness check failed, job will retry          |
| `error` / `fatal` | Failures with the `err` serializer; `fatal` for process-level crashes               |

These fields are replaced with `[redacted]` at the top level and one level deep: `token`, `botToken`, `authorization`, `initData`, `text`, `caption`, `payment`, `secret`, `password`, plus the `authorization` and `x-telegram-bot-api-secret-token` request headers. Request logs strip query strings and the secret segment of `/webhook/<bot-id>/<secret>` paths. Job logs carry ids, never `job.data`.

Use `childLogger(logger, { tenantId, botId, jobId, queue })` so every line in a handler or job has its correlation fields.

## Tests

| Command                 | Scope                                                                             |
| ----------------------- | --------------------------------------------------------------------------------- |
| `pnpm test:unit`        | `src/**/*.test.ts` and `test/architecture-boundaries.test.ts`; no services needed |
| `pnpm test:integration` | `test/**/*.test.ts` against real Postgres and Redis, run one file at a time       |
| `pnpm test`             | Both projects                                                                     |

Integration tests use `DATABASE_URL` and `REDIS_URL`, defaulting to the dev Compose ports, and fail fast with a hint when the services are down. They cover migrations on a fresh database (and a second idempotent run), `/readyz` with Redis up and unreachable, a `system:ping` job round trip and graceful shutdown without open handles.

Tests are quiet by default (`LOG_LEVEL=silent`). A failing integration test prints the log lines it captured. Run `LOG_LEVEL=debug pnpm test` to stream logs live.

## Architecture Boundaries

The layout and rules come from the project architecture guide: feature modules in `src/modules/<name>/` (`handlers/`, `routes/`, `jobs/`, `services/`, `repositories/`, `models/`, `schema.ts`, `index.ts`), shared plumbing in `src/infrastructure/`, generic helpers in `src/shared/`, composition roots in `src/apps/`.

`pnpm lint` enforces them with `no-restricted-imports` in `eslint.config.js`:

| Rule                     | Blocks                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| infrastructure → modules | `src/infrastructure/**` importing any module                                                                     |
| shared stays generic     | `src/shared/**` importing modules or infrastructure                                                              |
| public module API only   | imports of another module's `services/`, `repositories/`, `models/`, `handlers/`, `routes/`, `jobs/` or `schema` |
| no layer skipping        | `handlers/` and `routes/` importing `repositories/`                                                              |
| pure models              | `models/` importing services, repositories, infrastructure, grammY, Drizzle or BullMQ                            |

`test/architecture-boundaries.test.ts` lints a deliberately violating fixture and a few inline samples to prove the rules fire.

## Database Migrations

Each module will own its tables in `schema.ts`, re-exported by `src/infrastructure/db/schema.ts`. Change a schema, run `pnpm db:generate`, review the SQL in `drizzle/`, then `pnpm migrate`. The baseline migration `drizzle/0000_baseline.sql` creates no objects; it initializes the migrations journal.

## See Also

- [Deployment](deployment.md) — Docker image, staging stack and the deploy pipeline
- [README](../README.md) — quick start and commands
