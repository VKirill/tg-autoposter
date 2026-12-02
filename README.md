# TG Autoposter

> Multi-tenant Telegram autoposting: connect your own bot, and the service schedules, publishes, pins, unpins and deletes posts in your channels, groups and forums.

Every user creates a bot in @BotFather (or lets the service create a managed bot), adds it as an admin to their chats and sends content to it. One backend runs all tenant bots through per-bot webhooks; background workers do the time-based work.

**Status: Foundation.** The project scaffold, data layer, queues, health checks, tests, CI and staging deploy are in place. Bot onboarding and posting features arrive in the next milestones.

## Quick Start

Requires Node.js 24, pnpm 11 and Docker.

```bash
pnpm install                                   # pnpm also fetches Node 24 for scripts
cp .env.example .env
docker compose -f docker/compose.dev.yml up -d # Postgres and Redis on localhost
pnpm migrate
pnpm dev:webhook                               # HTTP server on :3000
pnpm dev:worker                                # BullMQ worker, in a second terminal
```

Check it:

```bash
curl -s localhost:3000/healthz   # {"status":"ok","version":"dev"}
curl -s localhost:3000/readyz    # {"status":"ok","version":"dev","checks":{"postgres":"ok","redis":"ok"}}
```

## Key Features

- **One codebase, three processes** — webhook server, worker and one-shot migrate, built from one Docker image
- **Typed configuration** — environment validated with zod at startup; errors name keys, never values
- **Structured logs** — pino JSON with redaction of bot tokens, `initData`, post text and payment data
- **Reliable jobs** — BullMQ on Redis with retries, exponential backoff and graceful shutdown
- **Enforced architecture** — ESLint rules block imports that cross module boundaries
- **Health endpoints** — `/healthz` for liveness, `/readyz` checks Postgres and Redis

## Commands

| Command                                        | What it does                                       |
| ---------------------------------------------- | -------------------------------------------------- |
| `pnpm dev:webhook` / `pnpm dev:worker`         | Run a process with reload, reading `.env`          |
| `pnpm migrate`                                 | Apply Drizzle migrations from `drizzle/`           |
| `pnpm db:generate`                             | Generate a migration from module `schema.ts` files |
| `pnpm build`                                   | Compile TypeScript to `dist/`                      |
| `pnpm start:webhook` / `pnpm start:worker`     | Run the compiled processes                         |
| `pnpm lint` / `pnpm typecheck` / `pnpm format` | ESLint with boundary rules, `tsc`, Prettier        |
| `pnpm test:unit`                               | Unit and architecture boundary tests               |
| `pnpm test:integration`                        | Tests against real Postgres and Redis              |

## Health Endpoints

| Endpoint       | Meaning                                                     | Codes      |
| -------------- | ----------------------------------------------------------- | ---------- |
| `GET /healthz` | The process is up; returns `version` (git SHA in Docker)    | 200        |
| `GET /readyz`  | Postgres and Redis answer within 2 s; per-dependency status | 200 or 503 |

Staging: [https://tg.vechkasov.ru/healthz](https://tg.vechkasov.ru/healthz).

## Tech Stack

TypeScript on Node.js 24 · Fastify · grammY (next milestone) · PostgreSQL 17 with Drizzle ORM · BullMQ on Redis 7 · pino · Vitest · Docker Compose · Angie · GitHub Actions.

---

## Documentation

| Guide                              | Description                                               |
| ---------------------------------- | --------------------------------------------------------- |
| [Development](docs/development.md) | Environment variables, logging, tests, architecture rules |
| [Deployment](docs/deployment.md)   | Docker image, OVH staging, CI/CD, rollback                |

## License

Not licensed for reuse yet (`UNLICENSED`).
