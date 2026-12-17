// Replaces the committed catalog source with the production API's current
// OpenAPI document and the scopes OAuth clients can be granted.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { checkApiVersion } from "@photon-ai/mcp-core/compiler/api-version";
import { revertsAgentAvatar } from "./agent-profile-avatar.mjs";
import { readApiVersion } from "./api-version.mjs";
import { grantableScopeNames } from "./oauth-scopes.mjs";

const origin = "https://api.photon.codes";
const catalog = new URL("../catalog/", import.meta.url);
const version = await readApiVersion();

async function fetchJson(path) {
  const response = await fetch(`${origin}${path}`, {
    headers: { "photon-version": version },
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`GET ${path} failed: ${response.status}`);
  }
  return response.json();
}

const openapi = await fetchJson(
  `/openapi.json?version=${encodeURIComponent(version)}`
);
checkApiVersion(version, openapi);
if (process.argv.includes("--check-version")) {
  process.exit(0);
}
const current = JSON.parse(
  await readFile(new URL("openapi.json", catalog), "utf8")
);
if (revertsAgentAvatar(current, openapi)) {
  console.log(
    "Catalog refresh deferred: production still returns the full agent profile for avatar writes."
  );
  process.exit(0);
}
const grantable = await fetchJson("/v1/auth/oauth/scopes");
const scopes = grantableScopeNames(grantable);

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
await mkdir(catalog, { recursive: true });
await writeFile(new URL("openapi.json", catalog), json(openapi));
await writeFile(new URL("oauth-scopes.json", catalog), json(scopes));
console.log(
  `Catalog source refreshed: ${Object.keys(openapi.paths ?? {}).length} paths, ${scopes.length} OAuth scopes.`
);
