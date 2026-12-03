# AGENTS.md

> Project map for AI agents. Keep it factual and update it when the structure changes significantly.

## Project Overview

TG Autoposter is a public, multi-tenant Telegram autoposting service: each user connects their own bot, adds it to their channels, groups and forums, and the service schedules, publishes, pins, unpins and deletes posts. Details: `.ai-factory/DESCRIPTION.md`.

## Tech Stack

- **Programming language:** TypeScript on Node.js 24, pnpm 11
- **HTTP:** Fastify (health endpoints and per-bot webhooks `POST /webhook/:botId/:secret`)
- **Bot framework:** grammY 1.48 with auto-retry, conversations, menu (per-bot webhooks or long polling)
- **Localization:** Fluent (`@fluent/bundle`), ru and en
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
│   │   ├── webhook-server.ts   # Health, webhook intake or polling for all active bots, primary bot bootstrap
│   │   ├── bot-pipeline.ts     # Per-bot middleware order and error boundary
│   │   ├── bot-runtime.ts      # Shared module/pipeline composition for webhook-server and worker
│   │   ├── tenant-directory.ts # Adapter: tenants public API → what other modules need
│   │   ├── bot-api-provider.ts # Bot API by bot id for modules (no tokens)
│   │   ├── worker.ts           # BullMQ workers: webhook updates, system, maintenance, publish, post-lifecycle
│   │   ├── migrate.ts          # One-shot migration runner
│   │   ├── bootstrap.ts        # Config + process logger, main-module check
│   │   └── lifecycle.ts        # Graceful shutdown: reverse-order close hooks with timeout
│   ├── infrastructure/
│   │   ├── config/             # zod env parsing (env.ts)
│   │   ├── logger/             # pino setup, redaction paths, redactUrl
│   │   ├── db/                 # Drizzle client, schema barrel, migration runner
│   │   ├── queue/              # Redis, queue names, scheduleJob, schedulers, job registry, per-bot rate limiter
│   │   ├── crypto/             # Secret box (AES-256-GCM) for tokens, webhook secret hashing
│   │   ├── i18n/               # Fluent wrapper: createI18n, t, negotiate
│   │   ├── telegram/           # Api factory, bot registry, webhook route, polling, menus, pending input
│   │   └── http/               # Fastify server, error handler (DomainError → 4xx), health routes
│   ├── shared/                 # Result, DomainError, TenantContext, clock, time zones, withTimeout
│   └── modules/
│       ├── tenants/            # Tenants, users, bots, onboarding, access, main menu, webhook health
│       ├── channels/           # Channels/groups/forums, bot rights, team roles, invites, daily rights check, forum topics
│       ├── posts/              # Notes, drafts, albums, scheduling, slots, publish job, content plan, pin/unpin/delete, recurring, batch edits, long formats
│       ├── templates/          # Channel templates, default options, reaction buttons, hidden text, quizzes, long-post chooser, media preview route
│       ├── analytics/          # Ad deals, advertisers, finance, member snapshots, post stats, tracked links (schema and repositories so far)
│       └── audience/           # Join requests, welcomes, subscriber tracking, broadcasts
├── locales/<lang>/<area>.ftl   # Fluent messages (ru, en)
├── test/                       # Integration tests, boundary test, deploy-docs test, fixtures, setup/services.ts
│   └── support/                # Fake Bot API server, update builders, bot harness, channel and posting fixtures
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
| `src/infrastructure/telegram/index.ts` | Bot registry, webhook route, polling, Telegram error summaries |
| `src/infrastructure/queue/index.ts` | `scheduleJob`, `jobIdFor`, schedulers, rate limiter, job registry |
| `test/support/fake-bot-api.ts` | Fake Telegram Bot API used by every integration test |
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
