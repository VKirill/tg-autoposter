/**
 * Schema barrel. Each feature module owns its tables in `src/modules/<name>/schema.ts`;
 * this file re-exports them so drizzle-kit and the Drizzle client see one schema.
 */
export * from "../../modules/tenants/schema.js";
export * from "../../modules/channels/schema.js";
export * from "../../modules/posts/schema.js";
