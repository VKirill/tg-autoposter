/**
 * Schema barrel. Each feature module owns its tables in `src/modules/<name>/schema.ts`;
 * this file re-exports them so drizzle-kit and the Drizzle client see one schema.
 */
export * from "../../modules/tenants/schema.js";
export * from "../../modules/channels/schema.js";
export * from "../../modules/posts/schema.js";
export * from "../../modules/templates/schema.js";
export * from "../../modules/analytics/schema.js";
export * from "../../modules/audience/schema.js";
export * from "../../modules/media/schema.js";
export * from "../../modules/integrations/schema.js";
export * from "../../modules/admin/schema.js";
