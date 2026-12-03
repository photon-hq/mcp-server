import {
  type Implementation,
  Server,
  type ServerContext,
} from "@modelcontextprotocol/server";
import type { CallParameters, ToolCall } from "./call-parameters.js";
import {
  type CapabilityProtocolFacts,
  executeCapability,
  type RuntimeDependencies as PolicyDependencies,
  quietReporting,
  toolCallsMetric,
} from "./execution/index.js";
import type { ExecutionPrincipal } from "./principal.js";
import type { ActivatedRuntimeRelease } from "./runtime-release.js";
import {
  type ServedTool,
  serveTools,
  type ToolDefinition,
  toolTable,
} from "./tools.js";

export interface RuntimeDependencies {
  readonly auth: ExecutionPrincipal;
  readonly canonicalMcpUrl?: string;
  readonly policy: PolicyDependencies;
  readonly serverInfo: Implementation;
  readonly verifyRequestState: (
    state: string,
    context: ServerContext
  ) => unknown | Promise<unknown>;
}

/** Dependencies resolved per call, for a server that outlives one request. */
export type SessionDependencies = Pick<
  RuntimeDependencies,
  "serverInfo" | "verifyRequestState"
> & {
  readonly forRequest: (context: ServerContext) => RuntimeDependencies;
};

function stateRecord(
  value: unknown
): value is Readonly<Record<string, unknown>> {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function advertisedContinuation(args: unknown): string | undefined {
  if (!stateRecord(args)) {
    return;
  }
  const { continuation } = args;
  return typeof continuation === "string" && continuation.length > 0
    ? continuation
    : undefined;
}

function protocolFacts(
  args: unknown,
  context: ServerContext
): CapabilityProtocolFacts {
  const sdkRequestState = context.mcpReq.requestState<unknown>();
  const continuation = advertisedContinuation(args);
  return {
    ...(continuation === undefined ? {} : { continuation }),
    ...(sdkRequestState === undefined ? {} : { sdkRequestState }),
  };
}

function executeRegisteredTool(
  args: ToolCall,
  context: ServerContext,
  entry: ActivatedRuntimeRelease["registrationPlan"][number],
  release: ActivatedRuntimeRelease,
  dependencies: RuntimeDependencies
) {
  const progressToken = context.mcpReq._meta?.progressToken;
  const notifyProgress =
    typeof progressToken === "string" || typeof progressToken === "number"
      ? async (
          update: Readonly<{
            readonly message: string;
            readonly progress: number;
            readonly total: number;
          }>
        ) =>
          await context.mcpReq.notify({
            method: "notifications/progress",
            params: { ...update, progressToken },
          })
      : undefined;
  return executeCapability(
    {
      auth: dependencies.auth,
      callArguments: args.callArguments,
      execution: entry.execution,
      input: args.input,
      ...(notifyProgress === undefined ? {} : { notifyProgress }),
      ...(entry.operationGetter === undefined
        ? {}
        : { operationGetter: entry.operationGetter }),
      protocolFacts: protocolFacts(args.input, context),
      releaseIdentity: release.releaseIdentity,
      signal: context.mcpReq.signal,
      toolDescription: entry.options.description,
    },
    dependencies.policy
  );
}

export interface ServerFactoryOptions {
  /**
   * Arguments added to every compiled tool; see {@link CallParameters}. A host
   * tool declares its own. The derived schemas are kept per object, so pass
   * the same object on every request.
   */
  readonly callParameters?: CallParameters;
  /**
   * Tools served next to the release's, in the same tools/list and
   * tools/call. A name the release already uses throws.
   */
  readonly tools?: readonly ToolDefinition[];
}

/**
 * Builds the protocol server for one request or session. It serves exactly
 * the release's tools and `options.tools`; it has no API to register more.
 */
export function createServerFactory(
  release: ActivatedRuntimeRelease,
  dependencies: RuntimeDependencies | SessionDependencies,
  options: ServerFactoryOptions = {}
): () => Server {
  const { callParameters } = options;
  // Dependencies enter here, once per request, with reporting that cannot
  // change a result; the dispatcher and the compiled tool share them.
  const quiet = (found: RuntimeDependencies): RuntimeDependencies => ({
    ...found,
    policy: quietReporting(found.policy),
  });
  let resolve: (context: ServerContext) => RuntimeDependencies;
  if ("forRequest" in dependencies) {
    const { forRequest } = dependencies;
    const resolved = new WeakMap<ServerContext, RuntimeDependencies>();
    resolve = (context) => {
      let found = resolved.get(context);
      if (found === undefined) {
        found = quiet(forRequest(context));
        resolved.set(context, found);
      }
      return found;
    };
  } else {
    const found = quiet(dependencies);
    resolve = () => found;
  }
  const table = toolTable([
    ...release.registrationPlan.map(
      (entry): ServedTool => ({
        capability: entry.execution.capability,
        definition: {
          annotations: entry.options.annotations,
          ...(callParameters === undefined ? {} : { callParameters }),
          description: entry.options.description,
          handler: (call, context) =>
            executeRegisteredTool(
              call,
              context,
              entry,
              release,
              resolve(context)
            ),
          inputSchema: entry.options.inputSchema,
          name: entry.name,
          ...(entry.options.title === undefined
            ? {}
            : { title: entry.options.title }),
        },
        outputSchema: entry.options.outputSchema,
      })
    ),
    ...(options.tools ?? []).map((definition): ServedTool => ({ definition })),
  ]);
  const callPolicy = (context: ServerContext) => resolve(context).policy;
  return () => {
    const verifyOfficialRequestState = async (
      state: string,
      context: ServerContext
    ): Promise<unknown> => {
      const current = resolve(context);
      try {
        const verify = () => dependencies.verifyRequestState(state, context);
        return current.policy.span
          ? await current.policy.span("mcp.continuation.verify", {}, verify)
          : await verify();
      } catch {
        current.policy.event?.(
          toolCallsMetric,
          { "mcp.result": "rejected" },
          1
        );
        current.policy.log?.("photon.mcp.tool.event", {
          "error.type": "invalid_request_state",
          "mcp.result": "rejected",
        });
        // biome-ignore lint/style/useErrorCause: retaining a verifier failure could retain signed-state details.
        throw new Error("invalid_request_state");
      }
    };
    // The low-level Server, because the table owns tools/list and tools/call:
    // McpServer's registerTool would fight it for those handlers.
    const server = new Server(dependencies.serverInfo, {
      cacheHints: {
        "tools/list": { cacheScope: "public", ttlMs: 300_000 },
      },
      jsonSchemaValidator: release.validator,
      requestState: { verify: verifyOfficialRequestState },
    });
    serveTools(server, table, callPolicy);
    return server;
  };
}
