// Compiles the committed catalog source into the runtime module the CLI
// embeds, and writes a reviewable bundle to .release/production/.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { checkApiVersion } from "@photon-ai/mcp-core/compiler/api-version";
import { compileRelease } from "@photon-ai/mcp-core/compiler/compile";
import {
  writeBundle,
  writeRuntimeModule,
} from "@photon-ai/mcp-core/compiler/release-artifacts/index";
import { restrictToOauthScopes } from "../dist/admission.js";
import { readApiVersion } from "./api-version.mjs";

const catalog = new URL("../catalog/", import.meta.url);
const output = new URL("../.release/production/", import.meta.url);

const bytes = await readFile(new URL("openapi.json", catalog));
const openapi = JSON.parse(bytes.toString("utf8"));
const version = await readApiVersion();
checkApiVersion(version, openapi);
const scopes = JSON.parse(
  await readFile(new URL("oauth-scopes.json", catalog), "utf8")
);
const { aggregate, excluded } = restrictToOauthScopes(openapi, scopes);

// Remove this swap once both Projects avatar writes stably return AgentProfileAvatar in production.
const avatar = aggregate.paths["/v1/projects/{projectId}/agent-profile/avatar"];
for (const [method, operationId, description, responseDescription] of [
  [
    "put",
    "commitAgentProfileAvatar",
    "Commits an agent avatar previously uploaded through createAgentProfileAvatarUpload and returns only avatarUrl. Call this only after the direct multipart upload succeeds, using the uploadId from the same upload session. The service validates the temporary object's Project ownership, size, content type, image bytes, dimensions, encryption, and age before changing the agent profile. Retrying the active uploadId returns the same URL.",
    "The committed agent avatar URL.",
  ],
  [
    "delete",
    "resetAgentProfileAvatar",
    "Resets the agent avatar to the project's default planet image and returns only avatarUrl. The planet is generated from the project ID. Resetting an already-default avatar returns the same URL. To use a discarded custom avatar again, upload and commit it again. This does not change the account's personal profile picture.",
    "The project's default agent avatar URL.",
  ],
]) {
  const operation = avatar?.[method];
  const success = operation?.responses?.[200];
  const json = success?.content?.["application/json"];
  if (
    version === "2026-07-01" &&
    operation?.operationId === operationId &&
    json?.schema?.$ref === "#/components/schemas/AgentProfile"
  ) {
    aggregate.components.schemas.AgentProfileAvatar ??= {
      additionalProperties: false,
      properties: {
        avatarUrl: { format: "uri", readOnly: true, type: "string" },
      },
      required: ["avatarUrl"],
      type: "object",
    };
    json.schema = { $ref: "#/components/schemas/AgentProfileAvatar" };
    success.description = responseDescription;
    operation.description = description;
  }
}

const compiled = compileRelease({
  aggregate,
  aggregateEtag: `"${createHash("sha256").update(bytes).digest("hex")}"`,
  compilerPolicy: {
    operationPollLimit: 3,
    pinnedHeaders: { "photon-version": version },
  },
  environment: "production",
});

await rm(output, { force: true, recursive: true });
await mkdir(output, { recursive: true });
await writeBundle(compiled, new URL("bundle", output).pathname);
await writeFile(
  new URL("excluded.json", output),
  `${JSON.stringify(excluded, null, 2)}\n`
);
await writeFile(
  new URL("tools.txt", output),
  `${compiled.tools
    .map((tool) => tool.name)
    .sort()
    .join("\n")}\n`
);
await writeRuntimeModule(
  compiled,
  new URL("../src/generated/runtime-release.ts", import.meta.url).pathname
);
console.log(
  `Compiled ${compiled.tools.length} tools; ${excluded.length} operations outside OAuth scopes excluded.`
);
