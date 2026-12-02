-- Baseline migration: creates no objects. It initializes drizzle's migrations
-- journal so later migrations generated from module schema.ts files apply in order.
SELECT 1;
