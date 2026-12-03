# TG Autoposter

Open-source Telegram autoposting service: connect your own bot, then schedule, publish, pin, unpin and auto-delete posts in channels, groups and forums.

## What it does

- Schedules posts from text, media, documents and albums into a content plan or a per-channel slot grid
- Pins and unpins posts, deletes them inside Telegram's 48-hour window, and reminds editors when manual deletion is needed
- Applies channel templates: signatures, URL and comment buttons, reactions, hidden continuations and quizzes
- Adds watermarks to photos, videos and albums, and turns photo albums into slideshow videos
- Tracks advertising posts, advertisers, income, clicks, reactions, channel growth and post statistics
- Handles join requests, welcome messages, subscriber lists and scheduled broadcasts
- Assists with text through DeepSeek: captions, headlines and generation
- Syncs schedules with Google Calendar and Google Sheets, and imports content from Notion pages or Telegram archives
- Runs in Russian and English, either as the owner's hosted multi-tenant service or as a private self-hosted instance

## Use the hosted bot

The owner's hosted instance is free: open [@vechkasov_post_bot](https://t.me/vechkasov_post_bot), send `/start`, connect your own bot with the managed-bot button or a @BotFather token, and add that bot as an administrator to your channels. Production runs at [tg.vechkasov.ru](https://tg.vechkasov.ru/healthz); the bot-less staging instance runs at [stage.tg.vechkasov.ru](https://stage.tg.vechkasov.ru/healthz).

## Self-host

Anyone with a Linux server, Docker and one bot token can run a private instance in about five minutes. Long polling works without a domain; the optional Caddy profile provides automatic HTTPS.

```bash
mkdir tg-autoposter && cd tg-autoposter
curl -fsSLo compose.selfhost.yml https://raw.githubusercontent.com/VKirill/tg-autoposter/main/docker/compose.selfhost.yml
curl -fsSLo init-env.sh https://raw.githubusercontent.com/VKirill/tg-autoposter/main/scripts/init-env.sh
bash init-env.sh
docker compose -f compose.selfhost.yml up -d
```

Read the full guide: [Self-hosting](docs/self-hosting.md).

## Development quick start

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

## Documentation

| Guide                                | Description                                               |
| ------------------------------------ | --------------------------------------------------------- |
| [Development](docs/development.md)   | Environment variables, logging, tests, architecture rules |
| [Deployment](docs/deployment.md)     | Docker image, OVH environments, CI/CD, rollback           |
| [Self-hosting](docs/self-hosting.md) | One-token install, HTTPS, updates, backups                |
| [User guide](docs/user-guide.md)     | Bot commands and posting workflows                        |
| [Load testing](docs/load-testing.md) | Load-test method, targets and results                     |

## Tech stack

TypeScript on Node.js 24 · grammY · Fastify · PostgreSQL 17 with Drizzle ORM · BullMQ on Redis 7 · Fluent · pino · Vitest · Docker Compose · GitHub Actions.

## License

[MIT](LICENSE) © 2026 Kirill Vechkasov.
