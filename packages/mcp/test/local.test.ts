import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  createMcpHandler,
  PROTOCOL_VERSION_META_KEY,
  type Server,
} from "@modelcontextprotocol/server";
import { compileRelease } from "@photon-ai/mcp-core/compiler/compile";
import { writeRuntimeModule } from "@photon-ai/mcp-core/compiler/release-artifacts/index";
import { activateRuntimeRelease } from "@photon-ai/mcp-core/runtime/runtime-release";
import { assert, describe, expect, it } from "vitest";
import pin from "../catalog/api-version.json" with { type: "json" };
import runtimeRelease, {
  runtimeReleaseChecksum,
} from "../src/generated/runtime-release.js";
import { createLocalServerFactory } from "../src/local.js";

const project = {
  additionalProperties: false,
  properties: { id: { type: "string" }, name: { type: "string" } },
  required: ["id", "name"],
  type: "object",
};

async function fixtureRelease() {
  const compiled = compileRelease({
    aggregate: {
      info: { title: "Local fixture", version: "1" },
      openapi: "3.1.0",
      paths: {
        "/v1/projects/{id}": {
          get: {
            operationId: "getProject",
            parameters: [
              {
                in: "path",
                name: "id",
                required: true,
                schema: { type: "string" },
              },
              {
                in: "header",
                name: "Photon-Version",
                required: true,
                schema: { const: "fixture-contract" },
              },
            ],
            responses: {
              "200": { content: { "application/json": { schema: project } } },
            },
            "x-required-permissions": ["project:read"],
          },
        },
      },
    },
    aggregateEtag: "local-fixture",
    compilerPolicy: {
      operationPollLimit: 3,
      pinnedHeaders: { "photon-version": "fixture-contract" },
    },
    environment: "production",
  });
  const directory = await mkdtemp(join(tmpdir(), "photon-mcp-local-"));
  const file = join(directory, "runtime-release.ts");
  try {
    const identity = await writeRuntimeModule(compiled, file);
    const emitted = (await import(
      `${pathToFileURL(file).href}?checksum=${identity.checksum}`
    )) as { readonly default: unknown };
    return await activateRuntimeRelease(emitted.default, identity.checksum);
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

async function call(
  factory: () => Server,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const handler = createMcpHandler(factory);
  const response = await handler.fetch(
    new Request("http://localhost/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method,
        params: {
          ...params,
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: {},
            [CLIENT_INFO_META_KEY]: { name: "local-test", version: "1" },
            [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          },
        },
      }),
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "mcp-method": method,
        "mcp-protocol-version": "2026-07-28",
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
      },
      method: "POST",
    })
  );
  const result = (await response.json()) as Record<string, unknown>;
  await handler.close();
  return result;
}

// The SDK client hosts such as OpenClaw embed. It validates any
// structuredContent against the tool's outputSchema, even on an isError result,
// and rejects the whole result when it does not match.
async function sdkClient(factory: () => Server): Promise<Client> {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await factory().connect(serverTransport);
  const client = new Client({ name: "sdk-client-test", version: "1" });
  await client.connect(clientTransport);
  // callTool validates output only for tools the client has listed.
  await client.listTools();
  return client;
}

async function callWithSdkClient(response: Response) {
  const factory = await createLocalServerFactory({
    config: {
      apiKey: "pho_ask_key_secret",
      apiUrl: "https://api.photon.codes",
    },
    fetch: () => Promise.resolve(response),
    release: await fixtureRelease(),
    version: "0.0.0-test",
  });
  const client = await sdkClient(factory);
  try {
    return await client.callTool({
      arguments: { path: { id: "project-1" } },
      name: "getProject",
    });
  } finally {
    await client.close();
  }
}

function problem(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, {
    headers: { "content-type": "application/problem+json" },
    status,
  });
}

const source = JSON.parse(
  await readFile(new URL("../catalog/openapi.json", import.meta.url), "utf8")
);
const hasAvatarRead =
  source.paths["/v1/projects/{projectId}/agent-profile/avatar"]?.get
    ?.operationId === "getAgentProfileAvatar";
const avatarOperations = [
  ["PUT", "commitAgentProfileAvatar", { uploadId: "upload-1" }],
  ["DELETE", "resetAgentProfileAvatar", undefined],
  ["GET", "getAgentProfileAvatar", undefined],
] as const;

describe("generated agent profile tools", () => {
  const release = activateRuntimeRelease(
    runtimeRelease,
    runtimeReleaseChecksum
  );
  const avatar = { avatarUrl: "https://example.com/avatar.png" };
  const path = { projectId: "pho_prj_demo" };

  it("advertises the avatar read exactly when the catalog includes it", async () => {
    expect(
      (await release).registrationPlan.some(
        (tool) => tool.name === "getAgentProfileAvatar"
      )
    ).toBe(hasAvatarRead);
  });

  it.each(
    avatarOperations.filter(([method]) => method !== "GET" || hasAvatarRead)
  )("%s returns only the avatar URL", async (method, name, body) => {
    const catalog = await release;
    const tool = catalog.registrationPlan.find((entry) => entry.name === name);
    assert.isDefined(tool, name);
    const output = tool.options.outputSchema["~standard"].jsonSchema.output({
      target: "draft-2020-12",
    });
    expect(output).toEqual({
      properties: {
        data: {
          properties: { avatarUrl: { format: "uri", type: "string" } },
          required: ["avatarUrl"],
          type: "object",
        },
        status: { const: 200 },
      },
      required: ["status", "data"],
      type: "object",
    });
    expect(tool.execution.capability.successRepresentations).toMatchObject([
      {
        mediaType: "application/json",
        schema: {
          $defs: {
            AgentProfileAvatar: {
              properties: {
                avatarUrl: { format: "uri", readOnly: true, type: "string" },
              },
              required: ["avatarUrl"],
            },
          },
          $ref: "#/$defs/AgentProfileAvatar",
        },
        status: 200,
      },
    ]);
    const requests: Request[] = [];
    let upstream = Response.json(avatar);
    const factory = await createLocalServerFactory({
      config: { apiKey: "test", apiUrl: "https://example.com" },
      fetch: (sent) => {
        requests.push(sent);
        return Promise.resolve(upstream);
      },
      release: catalog,
      version: "0.0.0-test",
    });
    const params = {
      arguments: body ? { body, path } : { path },
      name,
    };
    const { result } = await call(factory, "tools/call", params);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.method).toBe(method);
    expect(request?.headers.get("photon-version")).toBe(pin.version);
    expect(request?.url).toBe(
      "https://example.com/v1/projects/pho_prj_demo/agent-profile/avatar"
    );
    expect(await request?.text()).toBe(body ? JSON.stringify(body) : "");
    expect(result).toHaveProperty("structuredContent", {
      data: avatar,
      status: 200,
    });
    upstream = Response.json({
      ...avatar,
      extra: 42,
      firstName: "Ada",
      lastName: null,
    });
    const full = await call(factory, "tools/call", params);
    expect(full.result).toEqual(result);
    expect(full.result).toHaveProperty("content", [
      { text: JSON.stringify({ data: avatar, status: 200 }), type: "text" },
    ]);

    upstream = Response.json({ firstName: "Ada", lastName: null });
    const missing = await call(factory, "tools/call", params);
    expect(missing.result).toMatchObject({
      content: [{ text: expect.stringContaining('"stage":"response_schema"') }],
      isError: true,
    });
    expect(missing.result).not.toHaveProperty("structuredContent");
    const [response] = tool.execution.successRepresentations;
    assert(response && "validate" in response);
    for (const data of [{}, { avatarUrl: null }, { avatarUrl: "not a URI" }]) {
      expect(response.validate(data)).toBe(false);
      expect(tool.execution.validateOutput({ data, status: 200 })).toBe(false);
    }
  });

  it.each([
    [
      new Response("{", { headers: { "content-type": "application/json" } }),
      "response_body",
    ],
    [
      Response.json(avatar, { headers: { "content-type": "text/plain" } }),
      "response_type",
    ],
    [Response.json(avatar, { status: 201 }), "success_status"],
    [problem(403, { code: "policy_denied" }), "policy_denied"],
  ] as const)("preserves upstream errors for %s", async (response, reason) => {
    const factory = await createLocalServerFactory({
      config: { apiKey: "test", apiUrl: "https://example.com" },
      fetch: () => Promise.resolve(response),
      release: await release,
      version: "0.0.0-test",
    });
    const { result } = await call(factory, "tools/call", {
      arguments: { path },
      name: "resetAgentProfileAvatar",
    });
    expect(result).toMatchObject({
      content: [{ text: expect.stringContaining(reason) }],
      isError: true,
    });
    expect(result).not.toHaveProperty("structuredContent");
  });

  it.each([
    "getAgentProfile",
    "updateAgentProfile",
  ])("%s still requires the full profile", async (name) => {
    const tool = (await release).registrationPlan.find(
      (entry) => entry.name === name
    );
    assert.isDefined(tool, name);
    const { validateOutput } = tool.execution;
    expect(validateOutput({ data: avatar, status: 200 })).toBe(false);
    expect(
      validateOutput({
        data: { ...avatar, firstName: "Ada", lastName: null },
        status: 200,
      })
    ).toBe(true);
    const data = { ...avatar, firstName: "Ada", lastName: null };
    const factory = await createLocalServerFactory({
      config: { apiKey: "test", apiUrl: "https://example.com" },
      fetch: () => Promise.resolve(Response.json(data)),
      release: await release,
      version: "0.0.0-test",
    });
    const { result } = await call(factory, "tools/call", {
      arguments:
        name === "getAgentProfile"
          ? { path }
          : { body: { firstName: "Ada" }, path },
      name,
    });
    expect(result).toHaveProperty("structuredContent", { data, status: 200 });
  });
});

describe("createLocalServerFactory", () => {
  it("reports the release pin separately from the server version", async () => {
    const client = await sdkClient(
      await createLocalServerFactory({
        config: { apiKey: "test", apiUrl: "https://api.photon.codes" },
        release: await fixtureRelease(),
        version: "0.0.0-test",
      })
    );
    try {
      expect(client.getServerVersion()).toMatchObject({
        description: "Photon-Version: fixture-contract",
        version: "0.0.0-test",
      });
    } finally {
      await client.close();
    }
  });

  it("calls the configured API origin with the user's key", async () => {
    const requests: Request[] = [];
    const factory = await createLocalServerFactory({
      config: {
        apiKey: "pho_ask_key_secret",
        apiUrl: "https://api.photon.codes",
      },
      fetch: (sent) => {
        requests.push(sent);
        return Promise.resolve(
          Response.json({ id: "project-1", name: "Demo" }, { status: 200 })
        );
      },
      release: await fixtureRelease(),
      version: "0.0.0-test",
    });

    const listed = await call(factory, "tools/list");
    expect(
      (listed.result as { tools: { name: string }[] }).tools.map(
        (tool) => tool.name
      )
    ).toEqual(["getProject"]);

    const called = await call(factory, "tools/call", {
      arguments: { path: { id: "project-1" } },
      name: "getProject",
    });
    expect(called.result).toMatchObject({
      structuredContent: {
        data: { id: "project-1", name: "Demo" },
        status: 200,
      },
    });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url).toBe("https://api.photon.codes/v1/projects/project-1");
    expect(request?.headers.get("authorization")).toBe(
      "Bearer pho_ask_key_secret"
    );
    expect(request?.headers.get("user-agent")).toBe("photon-mcp/0.0.0-test");
    expect(request?.headers.get("photon-version")).toBe("fixture-contract");
  });

  it("returns an upstream denial as a tool error without the body", async () => {
    const factory = await createLocalServerFactory({
      config: {
        apiKey: "pho_ask_key_secret",
        apiUrl: "https://api.photon.codes",
      },
      fetch: () =>
        Promise.resolve(
          Response.json(
            { detail: "private denial detail" },
            {
              headers: { "content-type": "application/problem+json" },
              status: 403,
            }
          )
        ),
      release: await fixtureRelease(),
      version: "0.0.0-test",
    });
    const called = await call(factory, "tools/call", {
      arguments: { path: { id: "project-1" } },
      name: "getProject",
    });
    expect(called.result).toMatchObject({ isError: true });
    expect(JSON.stringify(called.result)).not.toContain(
      "private denial detail"
    );
  });
});

describe("tool errors seen by the MCP TypeScript SDK client", () => {
  it.each([
    [
      "an invalid API date",
      problem(400, {
        code: "INVALID_API_VERSION",
        detail: "Unknown API date.",
        sentPhotonVersion: "untrusted",
        supportedVersions: ["2026-07-01", "2026-08-01"],
      }),
      {
        code: "INVALID_API_VERSION",
        detail: "Unknown API date.",
        sentPhotonVersion: "fixture-contract",
        status: 400,
        supportedVersions: ["2026-07-01", "2026-08-01"],
      },
    ],
    [
      "a retired API date",
      problem(410, {
        code: "RETIRED_API_VERSION",
        detail: "This API date is retired.",
        supportedVersions: ["2026-08-01", "private", 123],
      }),
      {
        code: "RETIRED_API_VERSION",
        detail: "This API date is retired.",
        sentPhotonVersion: "fixture-contract",
        status: 410,
        supportedVersions: ["2026-08-01"],
      },
    ],
    [
      "a version code with the wrong HTTP status",
      problem(400, {
        code: "RETIRED_API_VERSION",
        detail: "private detail",
        status: 410,
        supportedVersions: ["2026-07-01"],
      }),
      { code: "RETIRED_API_VERSION", status: 400 },
    ],
    [
      "a validation Problem",
      problem(422, {
        code: "validation_failed",
        detail: "private validation detail",
        status: 422,
        title: "Request validation failed",
      }),
      {
        code: "validation_failed",
        status: 422,
        title: "Request validation failed",
      },
    ],
    [
      "a policy denial that omits its status",
      problem(403, { code: "policy_denied", title: "Denied by policy" }),
      { code: "policy_denied", status: 403, title: "Denied by policy" },
    ],
    [
      "a response that is not a Problem",
      new Response("<html>private gateway page</html>", {
        headers: { "content-type": "text/html" },
        status: 502,
      }),
      {
        code: "upstream_contract_violation",
        responseType: "text/html",
        stage: "error_response",
        upstreamStatus: 502,
      },
    ],
  ])("delivers %s to the agent as text", async (_name, response, details) => {
    const result = await callWithSdkClient(response);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const [block] = result.content as [{ text: string; type: string }];
    expect(block.type).toBe("text");
    expect(JSON.parse(block.text.slice(block.text.indexOf("{")))).toEqual(
      details
    );
    expect(block.text).not.toContain("private");
  });

  it("still validates structured content on success", async () => {
    const result = await callWithSdkClient(
      Response.json({ id: "project-1", name: "Demo" }, { status: 200 })
    );

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      data: { id: "project-1", name: "Demo" },
      status: 200,
    });
  });
});
