// Deliberate violation for test/architecture-boundaries.test.ts:
// infrastructure code importing a feature module. It is linted as if it lived
// in src/infrastructure/ and is excluded from the normal lint and typecheck.
import { posts } from "../../modules/posts/index.js";

export const leaked = posts;
