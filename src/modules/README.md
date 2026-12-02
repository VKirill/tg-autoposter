# Feature modules

Feature modules (`tenants`, `channels`, `posts`, `templates`, `audience`, `analytics`, `billing`, `integrations`) arrive in later milestones. Each module follows the layout and dependency rules in the project architecture: `handlers/`, `routes/`, `jobs/`, `services/`, `repositories/`, `models/`, `schema.ts` and a public `index.ts`.

Other code may import a module only through its `index.ts`. `pnpm lint` enforces these boundaries.
