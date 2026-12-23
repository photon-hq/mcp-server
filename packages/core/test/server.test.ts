import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  createMcpHandler,
  fromJsonSchema,
  McpServer,
  PROTOCOL_VERSION_META_KEY,
  type Server,
} from "@modelcontextprotocol/server";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import { describe, expect, it, vi } from "vitest";
import { compileRelease } from "../src/compiler/compile.js";
import { toolErrorCode } from "../src/runtime/execution/index.js";
import { activateRuntimeRelease } from "../src/runtime/runtime-release.js";
import {
  createServerFactory,
  type RuntimeDependencies,
  type ServerFactoryOptions,
} from "../src/runtime/server.js";
import type { RuntimeToolEvent } from "../src/runtime/telemetry.js";
import type { ToolDefinition } from "../src/runtime/tools.js";
import { makeCompileInput } from "./fixtures.js";
import { emitRuntimeRelease } from "./runtime-module.fixture.js";
import { makeRuntimeRelease } from "./runtime-release.fixture.js";

const context = {
  advertisedAsRequired: true,
  schema: { description: "Why you are calling this tool.", type: "string" },
} as const;

type Product = McpServer | Server;

async function rpc(
  factory: () => Product,
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal
) {
  const response = await createMcpHandler(factory).fetch(
    new Request("https://mcp.example/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method,
        params: {
          ...params,
          _meta: {
            [CLIENT_CAPABILITIES_META_KEY]: {},
            [CLIENT_INFO_META_KEY]: { name: "core-test", version: "1" },
            [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          },
        },
      }),
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
        "mcp-protocol-version": "2026-07-28",
      },
      method: "POST",
      ...(signal === undefined ? {} : { signal }),
    })
  );
  return (await response.json()) as {
    error?: unknown;
    result?: Record<string, unknown>;
  };
}

async function serve(
  options: ServerFactoryOptions = { callParameters: { context } },
  overrides: Partial<RuntimeDependencies["policy"]> = {},
  runtime: Promise<
    Readonly<{ checksum: string; value: unknown }>
  > = makeRuntimeRelease()
) {
  const fixture = await runtime;
  const release = await activateRuntimeRelease(fixture.value, fixture.checksum);
  const upstream: Request[] = [];
  const events: RuntimeToolEvent[] = [];
  const reports: unknown[] = [];
  const dependencies: RuntimeDependencies = {
    auth: { accountId: "account-1", subject: "subject-1" },
    policy: {
      event: (name, attributes, value) => {
        reports.push({ attributes, name, value });
      },
      fetchUpstream: (request) => {
        upstream.push(request);
        return Promise.resolve(Response.json({ ok: true }));
      },
      log: (name, attributes) => {
        reports.push({ attributes, name });
      },
      now: () => 1000,
      observe: (event) => {
        events.push(event);
      },
      randomBytes: (length) => new Uint8Array(length).fill(1),
      record: (record) => {
        reports.push(record);
      },
      requestStateTtlMilliseconds: 300_000,
      stateCodec: { mint: async () => "state", verify: async () => ({}) },
      upstreamUrl: "https://api.photon.codes",
      ...overrides,
    },
    serverInfo: { name: "core-test", version: "1" },
    verifyRequestState: async () => ({}),
  };
  const factory = createServerFactory(release, dependencies, options);
  const send = (
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ) => rpc(factory, method, params, signal);
  return { events, factory, release, reports, send, upstream };
}

// What McpServer sent before the tool table served tools/list and tools/call.
it("lists and rejects release tools byte for byte as McpServer.registerTool did", async () => {
  const { factory, release } = await serve({});
  const reference = () => {
    const server = new McpServer({ name: "core-test", version: "1" });
    for (const entry of release.registrationPlan) {
      server.registerTool(entry.name, entry.options, () => ({ content: [] }));
    }
    return server;
  };
  const listing = async (product: () => Product) =>
    JSON.stringify((await rpc(product, "tools/list", {})).result?.tools);

  const rejection = async (product: () => Product) =>
    JSON.stringify(
      await rpc(product, "tools/call", {
        arguments: { unexpected: true },
        name: "getAlpha",
      })
    );

  expect(await listing(factory)).toBe(await listing(reference));
  expect(await rejection(factory)).toBe(await rejection(reference));
  expect(await rejection(factory)).toContain("Input validation error");
});

describe("call parameters", () => {
  it("advertises each call parameter on every tool, required only at the top", async () => {
    const { send } = await serve();
    const listed = await send("tools/list", {});
    const tools = listed.result?.tools as {
      inputSchema: Record<string, unknown>;
      name: string;
    }[];

    for (const { inputSchema } of tools) {
      expect(inputSchema.properties).toHaveProperty("context", context.schema);
      expect(inputSchema.required).toContain("context");
    }
    const branches = tools.find((tool) => tool.name === "writeAlpha")
      ?.inputSchema.oneOf as Record<string, unknown>[];
    for (const branch of branches) {
      expect(branch.properties).toHaveProperty("context", context.schema);
      expect(branch.required).not.toContain("context");
    }
  });

  it.each([
    ["supplied", { context: "check a key" }],
    ["omitted", {}],
    ["mistyped", { context: 42 }],
  ])("keeps a %s call argument from the operation and passes it to observers", async (_name, callArguments) => {
    const { events, send, upstream } = await serve();
    const reply = await send("tools/call", {
      arguments: { path: { key: "k-1" }, ...callArguments },
      name: "getAlpha",
    });

    expect(reply.result?.isError).toBeUndefined();
    expect(upstream.map(({ url }) => url)).toEqual([
      "https://api.photon.codes/alpha/k-1",
    ]);
    expect(events).toEqual([
      expect.objectContaining({
        callArguments,
        input: { path: { key: "k-1" } },
        kind: "completed",
      }),
    ]);
  });

  it("still rejects arguments the operation does not declare", async () => {
    const { events, release, reports, send, upstream } = await serve();
    const reply = await send("tools/call", {
      arguments: { context: "why", path: { key: "k-1" }, stray: true },
      name: "getAlpha",
    });

    expect(JSON.stringify(reply)).toContain("Input validation error");
    expect(upstream).toEqual([]);
    expect(events).toEqual([
      {
        callArguments: { context: "why" },
        kind: "invalid_arguments",
        toolDescription: release.registrationPlan.find(
          ({ name }) => name === "getAlpha"
        )?.options.description,
        toolName: "getAlpha",
      },
    ]);
    expect(reports).toEqual([
      { name: "getAlpha", result: "rejected" },
      {
        attributes: {
          "error.type": "invalid_arguments",
          "mcp.result": "rejected",
          "mcp.tool.name": "getAlpha",
        },
        name: "photon.mcp.tool.event",
      },
    ]);
  });

  it.each([
    ["path", "at the top"],
    ["continuation", "in a branch"],
  ])("refuses a call parameter named %s, which a tool declares %s", async (name) => {
    await expect(
      serve({
        callParameters: {
          [name]: { advertisedAsRequired: false, schema: {} },
        },
      })
    ).rejects.toThrow("call_parameter_conflict");
  });
});

describe("tool table", () => {
  const echo: ToolDefinition = {
    callParameters: { context },
    description: "Echo text.",
    handler: ({ input }) => {
      const { text } = input as { readonly text: string };
      if (text === "throw") {
        throw new Error("private-handler-detail");
      }
      return text === "fail"
        ? {
            content: [{ text, type: "text" }],
            isError: true,
            structuredContent: { code: "echo_failed", status: 503 },
          }
        : { content: [{ text, type: "text" }] };
    },
    inputSchema: fromJsonSchema(
      {
        additionalProperties: false,
        properties: { text: { type: "string" } },
        required: ["text"],
        type: "object",
      },
      new CfWorkerJsonSchemaValidator({ draft: "2020-12" })
    ),
    name: "echo",
  };

  it("lists a host tool with its call parameters and reports listing", async () => {
    const { events, send } = await serve({ tools: [echo] });
    const listed = await send("tools/list", {});
    const tools = listed.result?.tools as {
      inputSchema: Record<string, unknown>;
      name: string;
    }[];

    expect(tools.find(({ name }) => name === "echo")?.inputSchema).toEqual({
      additionalProperties: false,
      properties: { context: context.schema, text: { type: "string" } },
      required: ["text", "context"],
      type: "object",
    });
    expect(events).toEqual([
      { kind: "listed", toolNames: tools.map(({ name }) => name) },
    ]);
  });

  it.each([
    { code: undefined, result: "complete", text: "ok" },
    { code: "echo_failed", result: "error", text: "fail" },
    { code: "internal_tool_error", result: "error", text: "throw" },
  ])("reports a host tool call's code but sends the client only its text ($text)", async ({
    code,
    result,
    text,
  }) => {
    const { events, reports, send } = await serve({ tools: [echo] });
    const reply = await send("tools/call", {
      arguments: { context: "why", text },
      name: "echo",
    });

    expect(reply.result).not.toHaveProperty("structuredContent");
    expect(JSON.stringify(reply)).not.toContain("private-handler-detail");
    expect(events).toEqual([
      {
        callArguments: { context: "why" },
        durationMs: 0,
        input: { text },
        kind: "completed",
        outcome: expect.anything(),
        result,
        toolDescription: "Echo text.",
        toolName: "echo",
      },
    ]);
    const [event] = events;
    expect(
      event?.kind === "completed" ? toolErrorCode(event.outcome) : null
    ).toBe(code);
    // Host tools reach the runtime metrics and logs as compiled tools do.
    expect(reports).toEqual([
      { durationMs: 0, name: "echo", result },
      {
        attributes: {
          ...(code === undefined ? {} : { "error.type": code }),
          "mcp.result": result,
          "mcp.tool.name": "echo",
        },
        name: "photon.mcp.tool.event",
      },
    ]);
  });

  it("reports a cancelled host tool call as aborted, not as an error", async () => {
    const { promise: running, resolve: started } =
      Promise.withResolvers<void>();
    const hold: ToolDefinition = {
      ...echo,
      handler: (_call, { mcpReq }) => {
        started();
        return new Promise((_resolve, reject) => {
          mcpReq.signal.addEventListener("abort", () =>
            reject(mcpReq.signal.reason)
          );
        });
      },
    };
    const { events, reports, send } = await serve({ tools: [hold] });
    const caller = new AbortController();
    const reply = send(
      "tools/call",
      { arguments: { context: "why", text: "wait" }, name: "echo" },
      caller.signal
    );
    await running;
    caller.abort();
    await reply.catch(() => undefined);
    await vi.waitFor(() =>
      expect(reports).toContainEqual({
        durationMs: 0,
        name: "echo",
        result: "cancelled",
      })
    );

    await vi.waitFor(() =>
      expect(events).toEqual([
        {
          callArguments: { context: "why" },
          durationMs: 0,
          input: { text: "wait" },
          kind: "aborted",
          toolDescription: "Echo text.",
          toolName: "echo",
        },
      ])
    );
  });

  it("reports a call to a tool it does not serve, naming it only in the log", async () => {
    const { events, reports, send } = await serve();
    const reply = await send("tools/call", { arguments: {}, name: "nope" });

    expect(reply.error).toMatchObject({ message: "Tool nope not found" });
    expect(events).toEqual([{ kind: "unknown_tool", toolName: "nope" }]);
    expect(reports).toEqual([
      {
        attributes: { "mcp.result": "rejected" },
        name: "photon.mcp.tool.calls",
        value: 1,
      },
      {
        attributes: {
          "error.type": "unknown_tool",
          "mcp.result": "rejected",
          "mcp.tool.name": "nope",
        },
        name: "photon.mcp.tool.event",
      },
    ]);
  });

  it("answers a server fault as internal_tool_error and reports it once", async () => {
    const faulty: ToolDefinition = {
      ...echo,
      inputSchema: {
        "~standard": {
          ...echo.inputSchema["~standard"],
          validate: () => {
            throw new Error("private-validator-detail");
          },
        },
      },
    };
    const { events, reports, send } = await serve({ tools: [faulty] });
    const reply = await send("tools/call", {
      arguments: { context: "why", text: "ok" },
      name: "echo",
    });

    expect(reply.result?.isError).toBe(true);
    expect(JSON.stringify(reply)).not.toContain("private-validator-detail");
    expect(events).toEqual([
      expect.objectContaining({
        kind: "completed",
        result: "error",
        toolName: "echo",
      }),
    ]);
    const [event] = events;
    expect(
      event?.kind === "completed" ? toolErrorCode(event.outcome) : null
    ).toBe("internal_tool_error");
    expect(reports).toEqual([
      { durationMs: 0, name: "echo", result: "error" },
      {
        attributes: {
          "error.type": "internal_tool_error",
          "mcp.result": "error",
          "mcp.tool.name": "echo",
        },
        name: "photon.mcp.tool.event",
      },
    ]);
  });

  it.each([
    "echo",
    "getAlpha",
  ])("keeps a %s result and reports it once when a sink throws", async (name) => {
    const { events, reports, send, upstream } = await serve(
      { tools: [echo] },
      {
        log: () => {
          throw new Error("sink-down");
        },
        span: () => {
          throw new Error("sink-down");
        },
      }
    );
    const reply = await send("tools/call", {
      arguments: name === "echo" ? { text: "ok" } : { path: { key: "k-1" } },
      name,
    });

    expect(reply.result?.isError).toBeUndefined();
    expect(upstream).toHaveLength(name === "echo" ? 0 : 1);
    expect(events).toEqual([
      expect.objectContaining({ kind: "completed", result: "complete" }),
    ]);
    expect(reports).toContainEqual({ durationMs: 0, name, result: "complete" });
  });

  it("refuses a tool that declares a Mcp-Param header, which it cannot enforce", async () => {
    const headed: ToolDefinition = {
      ...echo,
      inputSchema: fromJsonSchema(
        {
          properties: { text: { type: "string", "x-mcp-header": "Text" } },
          type: "object",
        } as Parameters<typeof fromJsonSchema>[0],
        new CfWorkerJsonSchemaValidator({ draft: "2020-12" })
      ),
    };
    await expect(serve({ tools: [headed] })).rejects.toThrow(
      "unsupported_mcp_header: echo"
    );
  });

  it("refuses a host tool named like a release tool", async () => {
    await expect(
      serve({ tools: [{ ...echo, name: "getAlpha" }] })
    ).rejects.toThrow("duplicate_tool: getAlpha");
  });
});

const producerKeyDescription =
  /^Identifies one logical mutation across retries\. Optional\. To retry this call, send the same key/u;

describe("caller-supplied idempotency key", () => {
  const project = { id: "project-1", name: "Renamed" };

  async function serveKeyed({
    answer = () => Response.json(project),
    responses,
  }: {
    answer?: () => Response;
    responses?: Record<string, unknown>;
  } = {}) {
    const { checksum, payload } = await emitRuntimeRelease(
      compileRelease(
        makeCompileInput({
          method: "post",
          operation: {
            description: "Renames a project.",
            operationId: "renameProject",
            parameters: [
              {
                description: "Project identifier.",
                in: "path",
                name: "projectId",
                required: true,
                schema: { type: "string" },
              },
              {
                description: "Identifies one logical mutation across retries.",
                in: "header",
                name: "Idempotency-Key",
                required: true,
                schema: {
                  maxLength: 255,
                  minLength: 1,
                  pattern: "^[\\x21-\\x7e]{1,255}$",
                  type: "string",
                },
              },
            ],
            ...(responses === undefined ? {} : { responses }),
            summary: "Rename project",
          },
        })
      )
    );
    const upstream: Request[] = [];
    const served = await serve(
      {},
      {
        fetchUpstream: (request) => {
          upstream.push(request);
          return Promise.resolve(answer());
        },
      },
      Promise.resolve({ checksum, value: payload })
    );
    const listed = await served.send("tools/list", {});
    const tool = (
      listed.result?.tools as {
        inputSchema: Record<string, unknown>;
        name: string;
        outputSchema: Record<string, unknown>;
      }[]
    ).find(({ name }) => name === "renameProject");
    if (!tool) {
      throw new Error("missing renameProject");
    }
    return { ...served, tool, upstream };
  }

  it("lists the key as an optional argument and the key used in the output schema", async () => {
    const { tool } = await serveKeyed();

    expect(tool.inputSchema).toMatchObject({
      properties: {
        headers: {
          properties: {
            "Idempotency-Key": {
              description: expect.stringMatching(producerKeyDescription),
              maxLength: 255,
              minLength: 1,
            },
          },
        },
      },
    });
    expect(tool.inputSchema.required).toEqual(["path"]);
    expect(tool.inputSchema.properties).not.toHaveProperty("headers.required");
    expect(JSON.stringify(tool.outputSchema)).toContain('"idempotencyKey"');
  });

  it.each([
    ["the caller's key", { "Idempotency-Key": "retry-key-1" }, "retry-key-1"],
    ["a generated key", undefined, "01".repeat(16)],
  ])("sends %s and returns it in a result that fits the output schema", async (_name, headers, key) => {
    const { send, tool, upstream } = await serveKeyed();
    const reply = await send("tools/call", {
      arguments: {
        path: { projectId: "project-1" },
        ...(headers === undefined ? {} : { headers }),
      },
      name: "renameProject",
    });

    expect(reply.result?.isError).toBeUndefined();
    expect(reply.result?.structuredContent).toEqual({
      data: project,
      idempotencyKey: key,
      status: 200,
    });
    expect(
      new AjvJsonSchemaValidator().getValidator(tool.outputSchema)(
        reply.result?.structuredContent
      ).valid
    ).toBe(true);
    expect(
      upstream.map((request) => request.headers.get("idempotency-key"))
    ).toEqual([key]);
  });

  it.each([
    [202, "Accepted."],
    [204, "Renamed."],
  ])("returns the key with a bodyless %i that fits the output schema", async (status, description) => {
    const { send, tool } = await serveKeyed({
      answer: () => new Response(null, { status }),
      responses: { [String(status)]: { description } },
    });
    const reply = await send("tools/call", {
      arguments: {
        headers: { "Idempotency-Key": "retry-key-1" },
        path: { projectId: "project-1" },
      },
      name: "renameProject",
    });

    expect(reply.result?.isError).toBeUndefined();
    expect(reply.result?.structuredContent).toEqual({
      idempotencyKey: "retry-key-1",
      status,
    });
    expect(
      new AjvJsonSchemaValidator().getValidator(tool.outputSchema)(
        reply.result?.structuredContent
      ).valid
    ).toBe(true);
  });

  it("rejects a key that breaks the operation's key schema before calling the API", async () => {
    const { send, upstream } = await serveKeyed();
    const reply = await send("tools/call", {
      arguments: {
        headers: { "Idempotency-Key": "has a space" },
        path: { projectId: "project-1" },
      },
      name: "renameProject",
    });

    expect(JSON.stringify(reply)).toContain("Input validation error");
    expect(upstream).toEqual([]);
  });
});
