import {
  isInputRequiredResult,
  ProtocolError,
  ProtocolErrorCode,
  type Server,
  type ServerContext,
  type StandardSchemaV1,
  type StandardSchemaWithJSON,
  type Tool,
  type ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { Capability } from "../release.js";
import {
  advertisedInputSchema,
  type CallParameters,
  splitArguments,
  type ToolCall,
} from "./call-parameters.js";
import {
  type CallReporting,
  clientResult,
  notify,
  observeCall,
  reportCompleted,
  toolCallsMetric,
} from "./execution/index.js";
import { errorResult, type Result } from "./execution/response.js";

/** A tool the server serves next to a release's compiled tools. */
export interface ToolDefinition {
  readonly annotations?: ToolAnnotations;
  /** Arguments added to this tool; see {@link CallParameters}. */
  readonly callParameters?: CallParameters;
  readonly description: string;
  /**
   * Runs a call whose input passed `inputSchema`; `call.input` is the
   * schema's output. An error result names its stable code and, for an HTTP
   * failure, its status in `structuredContent` ({@link toolErrorCode}); the
   * client receives only its text. A throw becomes `internal_tool_error`,
   * unless the caller cancelled the call.
   */
  readonly handler: (
    call: ToolCall,
    context: ServerContext
  ) => Result | Promise<Result>;
  /** Its JSON Schema is advertised; wrap a plain schema in `fromJsonSchema`. */
  readonly inputSchema: StandardSchemaWithJSON;
  readonly name: string;
  readonly title?: string;
}

type JsonObject = Readonly<Record<string, unknown>>;

/**
 * @internal A tool to serve. A release's compiled tool names the `capability`
 * it runs and its `outputSchema`; its run reports itself through execution.
 * The dispatcher reports every other run, and every call's refusal or fault.
 */
export interface ServedTool {
  readonly capability?: Capability;
  readonly definition: ToolDefinition;
  readonly outputSchema?: StandardSchemaWithJSON;
}

interface TableEntry extends ServedTool {
  readonly inputJson: Tool["inputSchema"];
  readonly outputJson?: JsonObject;
}

// tools/list must stay byte-identical to what McpServer advertised for the
// same schemas, because ChatGPT's reviewed tool definitions are pinned.
const jsonSchemaTarget = "draft-2020-12";

// SDK 2.0.0's isProvablyObjectShapedRoot, which it does not export; recheck
// on an SDK upgrade.
function objectRoot(schema: JsonObject): boolean {
  if (
    "properties" in schema ||
    "patternProperties" in schema ||
    "additionalProperties" in schema ||
    "required" in schema
  ) {
    return true;
  }
  for (const keyword of ["oneOf", "anyOf", "allOf"] as const) {
    const members = schema[keyword];
    if (Array.isArray(members) && members.length > 0) {
      return members.every(
        (member: unknown) =>
          member !== null &&
          typeof member === "object" &&
          ((member as JsonObject).type === "object" ||
            objectRoot(member as JsonObject))
      );
    }
  }
  return false;
}

// A server is built per request, but what a schema advertises depends only on
// the schema and the call parameters, so each pair derives it once.
const inputJsonCache = new WeakMap<
  StandardSchemaWithJSON,
  WeakMap<CallParameters, Tool["inputSchema"]>
>();
const outputJsonCache = new WeakMap<StandardSchemaWithJSON, JsonObject>();
const noCallParameters: CallParameters = Object.freeze({});

function listedInputSchema(
  schema: StandardSchemaWithJSON,
  callParameters: CallParameters = noCallParameters
): Tool["inputSchema"] {
  let byParameters = inputJsonCache.get(schema);
  if (byParameters === undefined) {
    byParameters = new WeakMap();
    inputJsonCache.set(schema, byParameters);
  }
  let listed = byParameters.get(callParameters);
  if (listed === undefined) {
    const own = advertisedInputSchema(
      schema["~standard"].jsonSchema.input({ target: jsonSchemaTarget }),
      callParameters
    );
    if (own.type !== undefined && own.type !== "object") {
      throw new TypeError("tool_input_not_object");
    }
    listed = Object.freeze({ type: "object" as const, ...own });
    byParameters.set(callParameters, listed);
  }
  return listed;
}

function listedOutputSchema(schema: StandardSchemaWithJSON): JsonObject {
  let listed = outputJsonCache.get(schema);
  if (listed === undefined) {
    const own = schema["~standard"].jsonSchema.output({
      target: jsonSchemaTarget,
    });
    listed = Object.freeze(
      own.type === undefined && objectRoot(own)
        ? { type: "object", ...own }
        : own
    );
    outputJsonCache.set(schema, listed);
  }
  return listed;
}

// SDK 2.0.0's formatIssue, which it does not export; recheck on an SDK upgrade.
function issueText(issues: readonly StandardSchemaV1.Issue[]): string {
  return issues
    .map(({ message, path }) =>
      path?.length
        ? `${path.map((key) => String(typeof key === "object" ? key.key : key)).join(".")}: ${message}`
        : message
    )
    .join(", ");
}

/** @internal The tools one server serves, checked and listed once. */
export interface ToolTable {
  readonly byName: ReadonlyMap<string, TableEntry>;
  readonly listed: readonly Tool[];
  readonly toolNames: readonly string[];
}

const mcpHeaderKeyword = "x-mcp-header";

// McpServer checks x-mcp-header declarations (SEP-2243) and createMcpHandler
// enforces their Mcp-Param headers, but neither runs for the low-level Server
// this table serves. A declaration would go unenforced, so none is accepted.
function declaresMcpHeader(inputJson: Tool["inputSchema"]): boolean {
  return Object.values(inputJson.properties ?? {}).some(
    (property) =>
      property !== null &&
      typeof property === "object" &&
      mcpHeaderKeyword in property
  );
}

/** @internal Two tools with one name throw, as does a Mcp-Param header. */
export function toolTable(tools: readonly ServedTool[]): ToolTable {
  const byName = new Map<string, TableEntry>();
  for (const tool of tools) {
    const { definition } = tool;
    if (byName.has(definition.name)) {
      throw new TypeError(`duplicate_tool: ${definition.name}`);
    }
    const inputJson = listedInputSchema(
      definition.inputSchema,
      definition.callParameters
    );
    if (declaresMcpHeader(inputJson)) {
      throw new TypeError(`unsupported_mcp_header: ${definition.name}`);
    }
    byName.set(definition.name, {
      ...tool,
      inputJson,
      ...(tool.outputSchema === undefined
        ? {}
        : { outputJson: listedOutputSchema(tool.outputSchema) }),
    });
  }
  return Object.freeze({
    byName,
    listed: Object.freeze(
      [...byName.values()].map(
        // biome-ignore assist/source/useSortedKeys: McpServer's wire order; ChatGPT's reviewed tools/list must stay byte-identical.
        ({ definition, inputJson, outputJson }): Tool => ({
          name: definition.name,
          title: definition.title,
          description: definition.description,
          inputSchema: inputJson,
          annotations: definition.annotations,
          ...(outputJson === undefined ? {} : { outputSchema: outputJson }),
        })
      )
    ),
    toolNames: Object.freeze([...byName.keys()]),
  });
}

async function hostOutcome(
  { definition }: ServedTool,
  call: ToolCall,
  context: ServerContext
): Promise<Result> {
  try {
    return await definition.handler(call, context);
  } catch {
    // A cancelled call still ends as aborted: observeCall checks the signal.
    return errorResult("internal_tool_error");
  }
}

/**
 * @internal Where the dispatcher reports a call: sinks that never throw, as
 * {@link quietReporting} makes them, and a clock.
 */
export type CallPolicy = (context: ServerContext) => CallReporting;

// A policy that cannot be resolved leaves the call unreported; it never
// changes the call's response.
function resolvedPolicy(
  policyFor: CallPolicy,
  context: ServerContext
): CallReporting | undefined {
  try {
    return policyFor(context);
  } catch {
    // Unreported, never refused.
  }
}

/**
 * @internal Serves the table through the protocol server's tools/list and
 * tools/call handlers. Every tools/call that names a tool ends in exactly one
 * observed event and reaches the runtime metrics and logs: a call that ran is
 * `completed` or `aborted`; a refused one is `invalid_arguments` or
 * `unknown_tool`, counted as `rejected`. When the server itself fails during a
 * call, such as a validator or a compiled tool that throws, the client gets
 * `internal_tool_error` and observers a `completed` event with that code. A
 * request the SDK refuses before dispatch (a malformed tools/call, an expired
 * requestState) never reaches the table.
 */
export function serveTools(
  server: Server,
  table: ToolTable,
  policyFor: CallPolicy
): void {
  const { byName, listed, toolNames } = table;
  server.registerCapabilities({ tools: { listChanged: true } });
  server.setRequestHandler("tools/list", (_request, context) => {
    notify(resolvedPolicy(policyFor, context)?.observe, {
      kind: "listed",
      toolNames,
    });
    return { tools: [...listed] };
  });
  server.setRequestHandler("tools/call", async (request, context) => {
    const { arguments: args, name } = request.params;
    const policy = resolvedPolicy(policyFor, context);
    const tool = byName.get(name);
    if (tool === undefined) {
      notify(policy?.observe, { kind: "unknown_tool", toolName: name });
      // The metric never names a tool the server does not serve.
      policy?.event?.(toolCallsMetric, { "mcp.result": "rejected" }, 1);
      policy?.log?.("photon.mcp.tool.event", {
        "error.type": "unknown_tool",
        "mcp.result": "rejected",
        "mcp.tool.name": name,
      });
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Tool ${name} not found`
      );
    }
    const { capability, definition } = tool;
    const { callArguments, input: rawInput } = splitArguments(
      args ?? {},
      definition.callParameters ?? {}
    );
    const named = {
      callArguments,
      ...(capability === undefined ? {} : { capability }),
      toolDescription: definition.description,
      toolName: name,
    };
    const startedAt = policy?.now();
    let input: unknown = rawInput;
    let result: Result;
    try {
      const checked =
        await definition.inputSchema["~standard"].validate(rawInput);
      if (checked.issues !== undefined) {
        notify(policy?.observe, {
          callArguments,
          kind: "invalid_arguments",
          toolDescription: definition.description,
          toolName: name,
        });
        policy?.record({ name, result: "rejected" });
        policy?.log?.("photon.mcp.tool.event", {
          "error.type": "invalid_arguments",
          "mcp.result": "rejected",
          "mcp.tool.name": name,
        });
        return {
          content: [
            {
              text: `Input validation error: Invalid arguments for tool ${name}: ${issueText(checked.issues)}`,
              type: "text",
            },
          ],
          isError: true,
        };
      }
      input = checked.value;
      const call = { callArguments, input };
      const run = () => hostOutcome(tool, call, context);
      if (capability !== undefined) {
        result = await definition.handler(call, context);
      } else if (policy === undefined) {
        result = await run();
      } else {
        result = await observeCall(
          { ...named, input, signal: context.mcpReq.signal },
          policy,
          async () => ({ outcome: await run() })
        );
      }
    } catch (error) {
      // A cancelled call was already reported as aborted, or never ran.
      if (context.mcpReq.signal.aborted) {
        throw error;
      }
      result = errorResult("internal_tool_error");
      if (policy !== undefined) {
        const ended = policy.now();
        reportCompleted(
          { ...named, input },
          policy,
          { outcome: result },
          Math.max(0, ended - (startedAt ?? ended))
        );
      }
    }
    const sent = clientResult(result);
    return isInputRequiredResult(sent)
      ? sent
      : server.projectCallToolResult(sent, tool.outputJson);
  });
}
