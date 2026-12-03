import { readdir, readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);

async function read(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, root), "utf8");
}

/** Variables the deploy script reads with a default or a required check: `${NAME:-…}` / `${NAME:?…}`. */
function deployScriptVariables(script: string): string[] {
  return [...script.matchAll(/\$\{([A-Z][A-Z0-9_]*):[-?]/g)].map((match) => match[1] ?? "");
}

/** Variables Compose interpolates: `${NAME}` or `${NAME:-…}`. */
function composeVariables(compose: string): string[] {
  return [...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((match) => match[1] ?? "");
}

async function documentation(): Promise<string> {
  const docs = (await readdir(new URL("docs/", root))).filter((name) => name.endsWith(".md"));
  const pages = await Promise.all([read("README.md"), ...docs.map((name) => read(`docs/${name}`))]);
  return pages.join("\n");
}

describe("deploy and compose variables are documented", () => {
  it("extracts the variables the deploy script and compose files use", async () => {
    const scriptVars = deployScriptVariables(await read("deploy/deploy.sh"));
    const composeVars = composeVariables(await read("docker/compose.yml"));
    const selfhostComposeVars = composeVariables(await read("docker/compose.selfhost.yml"));
    expect(scriptVars).toEqual(
      expect.arrayContaining([
        "APP_VERSION",
        "DEPLOY_DIR",
        "PUBLIC_URL",
        "READY_TIMEOUT_S",
        "COMPOSE_PROJECT",
        "HTTP_HOST_PORT",
        "IMAGE_NAME",
      ]),
    );
    expect(composeVars).toEqual(
      expect.arrayContaining(["IMAGE_NAME", "IMAGE_TAG", "HTTP_HOST_PORT"]),
    );
    expect(selfhostComposeVars).toEqual(
      expect.arrayContaining(["TG_AUTOPOSTER_VERSION", "DOMAIN", "POSTGRES_PASSWORD"]),
    );
  });

  it("names every variable somewhere in README.md or docs/", async () => {
    const used = new Set([
      ...deployScriptVariables(await read("deploy/deploy.sh")),
      ...composeVariables(await read("docker/compose.yml")),
      ...composeVariables(await read("docker/compose.selfhost.yml")),
    ]);
    const docs = await documentation();
    const missing = [...used].filter((name) => !new RegExp(`\\b${name}\\b`).test(docs)).sort();
    expect(missing, "add these variables to docs/deployment.md or docs/development.md").toEqual([]);
  });
});
