# AGENTS.md

> Project map for AI agents. Keep it factual and update it when the structure changes significantly.

## Project Overview

TG Autoposter is a public, multi-tenant Telegram autoposting service: each user connects their own bot, adds it to their channels, groups and forums, and the service schedules, publishes, pins, unpins and deletes posts. Details: `.ai-factory/DESCRIPTION.md`.

## Tech Stack

- **Programming language:** TypeScript on Node.js 24
- **Framework:** grammY (webhooks, many tenant bots in one backend)
- **Database:** PostgreSQL 17
- **ORM:** Drizzle ORM
- **Queue:** BullMQ on Redis

## Project Structure

No application code yet. Current layout:

```
tg-autoposter/
├── PLAN.md                 # Local only, not in git: functional analysis of the reference bot and the first roadmap draft
├── AGENTS.md               # This map
├── CLAUDE.md               # Loads AGENTS.md for Claude Code
├── .ai-factory.json        # AI Factory installation state
├── skills-lock.json        # Versions of external skills from skills.sh
├── .ai-factory/            # Local only, not in git: AI Factory description, architecture, rules, plans
│   ├── config.yaml
│   ├── DESCRIPTION.md
│   ├── ARCHITECTURE.md
│   ├── rules/base.md
│   └── skill-context/      # Project overrides for AI Factory skills (managed by BB AIF Helper)
└── .claude/
    ├── skills/             # aif-* skills, drizzle-orm-patterns, bullmq-specialist, telegram-posting-bot
    └── agents/             # AI Factory agent definitions
```

The application folder layout is defined in `.ai-factory/ARCHITECTURE.md`.

## Key Entry Points

| File | Purpose |
|------|---------|
| `PLAN.md` | Local only, not in git: feature map of the reference product, Telegram constraints, phased roadmap draft |
| `.ai-factory/DESCRIPTION.md` | Current product and stack specification (supersedes PLAN.md where they differ) |
| `.ai-factory/ARCHITECTURE.md` | Layers, module boundaries, folder structure |
| `.claude/skills/telegram-posting-bot/SKILL.md` | Telegram Bot API limits and rules for this service |

## Documentation

| Document | Path | Description |
|----------|------|-------------|
| Plan | PLAN.md | Local only, not in git: analysis of the reference bot and the first implementation plan (Russian) |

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
