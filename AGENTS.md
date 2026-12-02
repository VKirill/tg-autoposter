# AGENTS.md

> Project map for AI agents. Keep it factual and update it when the structure changes significantly.

## Project Overview

TG Autoposter is a public, multi-tenant Telegram autoposting service: each user connects their own bot, adds it to their channels, groups and forums, and the service schedules, publishes, pins, unpins and deletes posts. Details: `.ai-factory/DESCRIPTION.md`.

## Tech Stack

- **Programming language:** TypeScript on Node.js 24, pnpm 11
- **HTTP:** Fastify (health endpoints now; tenant bot webhooks next)
- **Bot framework:** grammY (webhooks, many tenant bots in one backend; next milestone)
- **Database:** PostgreSQL 17 with Drizzle ORM (postgres-js driver, drizzle-kit migrations)
- **Queue:** BullMQ on Redis 7 (ioredis)
- **Logging:** pino with redaction; **Config:** zod; **Tests:** Vitest
- **Delivery:** Docker Compose on OVH behind Angie, GitHub Actions CI/CD

## Project Structure

Foundation milestone: scaffold, data layer, queues, health checks, tests, CI and staging deploy. Feature modules arrive in later milestones.

```
tg-autoposter/
├── src/
│   ├── apps/                   # Composition roots (process entry points)
│   │   ├── webhook-server.ts   # Postgres + Redis + Fastify with /healthz and /readyz
│   │   ├── worker.ts           # BullMQ workers (system queue for now)
│   │   ├── migrate.ts          # One-shot migration runner
│   │   ├── bootstrap.ts        # Config + process logger, main-module check
│   │   └── lifecycle.ts        # Graceful shutdown: reverse-order close hooks with timeout
│   ├── infrastructure/
│   │   ├── config/             # zod env parsing (env.ts)
│   │   ├── logger/             # pino setup, redaction paths, redactUrl
│   │   ├── db/                 # Drizzle client, schema barrel, migration runner
│   │   ├── queue/              # Redis connections, queue names, job defaults, worker factory, system jobs
│   │   └── http/               # Fastify server, error handler, health routes
│   ├── shared/                 # Result, DomainError, clock, withTimeout
│   └── modules/                # Feature modules (empty; see README.md inside)
├── test/                       # Integration tests, boundary test, deploy-docs test, fixtures, setup/services.ts
├── drizzle/                    # SQL migrations and drizzle-kit metadata
├── docker/
│   ├── Dockerfile              # One image for all roles
│   ├── compose.yml             # Staging/production stack
│   ├── compose.dev.yml         # Local Postgres and Redis
│   └── angie/                  # Angie site template for tg.vechkasov.ru
├── deploy/deploy.sh            # Staging deploy with rollback (run by the OVH runner)
├── .github/workflows/          # ci.yml, deploy.yml
├── docs/                       # development.md, deployment.md
├── README.md
├── AGENTS.md                   # This map
├── CLAUDE.md                   # Loads AGENTS.md for Claude Code
├── PLAN.md                     # Local only, not in git: analysis of the reference bot
├── .ai-factory/                # Local only, not in git: description, architecture, rules, plans
└── .claude/                    # aif-* skills, project skills, agent definitions
```

The full target layout and dependency rules are in `.ai-factory/ARCHITECTURE.md`; `eslint.config.js` enforces the import boundaries.

## Key Entry Points

| File | Purpose |
|------|---------|
| `src/apps/webhook-server.ts` | Webhook server process (`startWebhookServer`) |
| `src/apps/worker.ts` | Worker process (`startWorker`) |
| `src/apps/migrate.ts` | Migration process |
| `src/infrastructure/config/env.ts` | All environment variables and defaults |
| `src/infrastructure/logger/logger.ts` | Log format and redaction list |
| `eslint.config.js` | Architecture boundary rules |
| `docker/compose.yml` | Staging stack |
| `deploy/deploy.sh` | Deploy and rollback steps |
| `.ai-factory/DESCRIPTION.md` | Product and stack specification (local only) |
| `.ai-factory/ARCHITECTURE.md` | Layers, module boundaries, folder structure (local only) |
| `.claude/skills/telegram-posting-bot/SKILL.md` | Telegram Bot API limits and rules for this service |

## Documentation

| Document | Path | Description |
|----------|------|-------------|
| README | README.md | Landing page, quick start, commands |
| Development | docs/development.md | Env variables, logging, tests, boundaries |
| Deployment | docs/deployment.md | Docker, OVH staging, CI/CD, rollback |
| Plan | PLAN.md | Local only: reference bot analysis (Russian) |

## AI Context Files

| File | Purpose |
|------|---------|
| AGENTS.md | Project map for agents |
| .ai-factory/DESCRIPTION.md | Product specification and tech stack |
| .ai-factory/ARCHITECTURE.md | Architecture decisions and dependency rules |
| .ai-factory/rules/base.md | Coding conventions |
| CLAUDE.md | Claude Code entry file that imports AGENTS.md |

## Agent Rules

- Run shell commands one step at a time instead of chaining unrelated commands.
  - Wrong: `git checkout main && git pull`
  - Right: first `git checkout main`, then `git pull origin main`
- Never delete files with `rm`; move them to Trash with `/usr/bin/trash <path>`.
- Never print, log or commit bot tokens or other secrets; secrets live in `bb env-catalog`.
- Production deploys go through GitHub Actions to the OVH server only.
