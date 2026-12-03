import type {
  CallToolResult,
  InputRequiredResult,
} from "@modelcontextprotocol/server";
import type { Capability } from "../../release.js";
import type { CallArguments } from "../call-parameters.js";
import { type InvocationDependencies, InvocationError } from "../invoke.js";
import type { ExecutionPrincipal } from "../principal.js";
import type { ActivatedRuntimeRelease } from "../runtime-release.js";
import type {
  RuntimeToolEvent,
  Telemetry,
  ToolObserver,
  ToolResult,
} from "../telemetry.js";
import {
  errorResult,
  type Result,
  upstreamContractViolation,
} from "./response.js";
import {
  canonical,
  invokeAndContinue,
  type LifecycleDisposition,
  resolveStateDisposition,
} from "./state.js";

export interface RuntimeDependencies extends InvocationDependencies {
  readonly event?: Telemetry["event"];
  readonly observe?: ToolObserver;
  readonly randomBytes: (length: number) => Uint8Array;
  readonly record: (
    event: Readonly<{ durationMs?: number; name: string; result: string }>
  ) => void;
  readonly requestStateTtlMilliseconds: number;
  readonly span?: Telemetry["span"];
  readonly stateCodec: Readonly<{
    mint: (value: Readonly<Record<string, unknown>>) => Promise<string>;
    verify: (value: string) => Promise<Readonly<Record<string, unknown>>>;
  }>;
}

function emit(
  dependencies: RuntimeDependencies,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  value?: number
): void {
  dependencies.event?.(name, attributes, value);
}

async function traced<T>(
  dependencies: Pick<RuntimeDependencies, "span">,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  callback: () => T | Promise<T>
): Promise<T> {
  return dependencies.span
    ? dependencies.span(name, attributes, callback)
    : await callback();
}

export interface CapabilityProtocolFacts {
  readonly continuation?: string;
  readonly sdkRequestState?: unknown;
}

export interface CapabilityExecutionRequest {
  readonly auth: ExecutionPrincipal;
  /** Reaches observers only; never the operation or its continuation. */
  readonly callArguments: CallArguments;
  readonly execution: ActivatedRuntimeRelease["registrationPlan"][number]["execution"];
  readonly input: unknown;
  readonly notifyProgress?: (
    update: Readonly<{
      readonly message: string;
      readonly progress: number;
      readonly total: number;
    }>
  ) => Promise<void>;
  readonly operationGetter?: ActivatedRuntimeRelease["registrationPlan"][number]["execution"];
  readonly protocolFacts: CapabilityProtocolFacts;
  readonly releaseIdentity: string;
  readonly signal: AbortSignal;
  /** Reaches observers only, as tools/list shows it. */
  readonly toolDescription: string;
}

type PolicyExecution = Readonly<{
  disposition?: LifecycleDisposition;
  outcome: Result;
}>;

const encoder = new TextEncoder();
const totalExecutionMilliseconds = 30_000;

function object(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && !Array.isArray(value) && typeof value === "object"
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function originalInput(input: unknown): unknown {
  if (input === null || Array.isArray(input) || typeof input !== "object") {
    return input;
  }
  const { continuation: _continuation, ...value } = input as Record<
    string,
    unknown
  >;
  return value;
}

async function inputHash(input: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(JSON.stringify(canonical(input)))
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function executeCapabilityInner(
  request: CapabilityExecutionRequest,
  dependencies: RuntimeDependencies
): Promise<PolicyExecution> {
  try {
    const deadline = dependencies.now() + totalExecutionMilliseconds;
    const hash = await inputHash(originalInput(request.input));
    const disposition = await resolveStateDisposition(
      request,
      dependencies,
      deadline
    );
    if (disposition.kind === "outcome") {
      return {
        ...(disposition.disposition === undefined
          ? {}
          : { disposition: disposition.disposition }),
        outcome: disposition.outcome,
      };
    }
    return {
      outcome: await invokeAndContinue(request, dependencies, deadline, hash),
    };
  } catch (error) {
    if (request.signal.aborted) {
      throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (error instanceof InvocationError) {
      if (error.code === "upstream_redirect_rejected" && error.upstream) {
        return {
          outcome: upstreamContractViolation(
            error.upstream.status,
            error.upstream.contentType,
            "redirect"
          ),
        };
      }
      return {
        outcome: errorResult(
          error.code === "invalid_path_parameter"
            ? error.code
            : "upstream_contract_violation"
        ),
      };
    }
    return { outcome: errorResult("internal_tool_error") };
  }
}

function toolOutcomeName(
  outcome: Result,
  disposition?: LifecycleDisposition
): ToolResult {
  if (disposition !== undefined) {
    return disposition;
  }
  if (outcome.resultType === "input_required") {
    return "pending";
  }
  const data = object(object(outcome.structuredContent).data);
  if (object(data.operation ?? data).state === "cancelled") {
    return "cancelled";
  }
  return outcome.isError === true ? "error" : "complete";
}

export function toolErrorCode(outcome: Result): string | undefined {
  if (outcome.isError !== true) {
    return;
  }
  const { code } = object(outcome.structuredContent);
  return typeof code === "string" ? code : undefined;
}

/**
 * The HTTP status an error result reports: an upstream problem's `status`, or
 * the `upstreamStatus` of a response that broke the contract.
 */
export function toolErrorStatus(outcome: Result): number | undefined {
  if (outcome.isError !== true) {
    return;
  }
  const { status, upstreamStatus } = object(outcome.structuredContent);
  const value = status ?? upstreamStatus;
  return typeof value === "number" ? value : undefined;
}

/** @internal Hands an event to an observer; an observer failure is ignored. */
export function notify(
  observe: ToolObserver | undefined,
  event: RuntimeToolEvent
): void {
  try {
    // An async function is assignable to ToolObserver; swallow its rejection.
    const pending: unknown = observe?.(event);
    if (pending instanceof Promise) {
      pending.catch(() => undefined);
    }
  } catch {
    // Observer failures must never change tool execution or responses.
  }
}

function quietly<A extends unknown[]>(
  sink: (...args: A) => unknown
): (...args: A) => void {
  return (...args) => {
    try {
      const pending = sink(...args);
      if (pending instanceof Promise) {
        pending.catch(() => undefined);
      }
    } catch {
      // A sink failure loses one report and nothing else.
    }
  };
}

// A span that fails runs or keeps its callback exactly once: when the sink
// throws before the callback starts, the callback runs unspanned; when it
// throws after, the callback's own result or error stands.
function quietSpan(
  span: NonNullable<RuntimeDependencies["span"]>
): NonNullable<RuntimeDependencies["span"]> {
  return async <T>(
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    callback: () => T | Promise<T>
  ): Promise<T> => {
    let running: Promise<T> | undefined;
    const run = () => {
      running ??= Promise.resolve().then(callback);
      return running;
    };
    try {
      return await span(name, attributes, run);
    } catch {
      return await run();
    }
  };
}

/**
 * @internal The same dependencies, with sinks that never throw, so that
 * reporting never changes a call's result: `event`, `log`, `observe`,
 * `record` and `span`.
 */
export function quietReporting(
  dependencies: RuntimeDependencies
): RuntimeDependencies {
  const { event, log, observe, record, span } = dependencies;
  return {
    ...dependencies,
    ...(event === undefined ? {} : { event: quietly(event) }),
    ...(log === undefined ? {} : { log: quietly(log) }),
    ...(observe === undefined ? {} : { observe: quietly(observe) }),
    record: quietly(record),
    ...(span === undefined ? {} : { span: quietSpan(span) }),
  };
}

/** @internal The runtime metric that counts tool calls by result. */
export const toolCallsMetric = "photon.mcp.tool.calls";

// MCP clients validate any structuredContent against the tool's outputSchema,
// even on an isError result, and reject the whole result when it does not
// match. No error result takes structuredContent to the client: its text
// content carries the same sanitized fields, and observers keep the code.
/** @internal The result a client receives for an outcome. */
export function clientResult(outcome: Result): Result {
  if (outcome.isError !== true || !("structuredContent" in outcome)) {
    return outcome;
  }
  const { structuredContent: _structuredContent, ...result } = outcome;
  return result as Result;
}

/** @internal What reporting one tool call needs. */
export type CallReporting = Pick<
  RuntimeDependencies,
  "event" | "log" | "now" | "observe" | "record" | "span"
>;

/** @internal One tool call, as its reports name it. */
export interface ObservedCall {
  /** Span attributes beyond the tool name. */
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly callArguments: CallArguments;
  readonly capability?: Capability;
  readonly input: unknown;
  readonly signal: AbortSignal;
  readonly toolDescription: string;
  readonly toolName: string;
}

/**
 * @internal Reports how a call that ran ended: a duration record, exactly one
 * `completed` event and a log line.
 */
export function reportCompleted(
  call: Omit<ObservedCall, "attributes" | "signal">,
  dependencies: CallReporting,
  ended: Readonly<{ disposition?: LifecycleDisposition; outcome: Result }>,
  durationMs: number
): void {
  const { callArguments, input, toolDescription, toolName } = call;
  const { outcome } = ended;
  const result = toolOutcomeName(outcome, ended.disposition);
  dependencies.record({ durationMs, name: toolName, result });
  notify(dependencies.observe, {
    callArguments,
    ...(call.capability === undefined ? {} : { capability: call.capability }),
    durationMs,
    input,
    kind: "completed",
    outcome,
    result,
    toolDescription,
    toolName,
  });
  const errorType = toolErrorCode(outcome);
  dependencies.log?.("photon.mcp.tool.event", {
    ...(errorType === undefined ? {} : { "error.type": errorType }),
    "mcp.result": result,
    "mcp.tool.name": toolName,
  });
}

/**
 * @internal Runs one tool call and reports how it ended: a span, a duration
 * record, exactly one terminal event and a log line. A cancelled call reports
 * `aborted` and rethrows.
 */
export async function observeCall(
  call: ObservedCall,
  dependencies: CallReporting,
  run: () => Promise<
    Readonly<{ disposition?: LifecycleDisposition; outcome: Result }>
  >
): Promise<Result> {
  const { callArguments, input, signal, toolDescription, toolName } = call;
  const startedAt = dependencies.now();
  const elapsed = () => Math.max(0, dependencies.now() - startedAt);
  let ended: Awaited<ReturnType<typeof run>>;
  try {
    ended = await traced(
      dependencies,
      "mcp.tool.call",
      { ...call.attributes, "mcp.tool.name": toolName },
      run
    );
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) {
      const durationMs = elapsed();
      dependencies.record({ durationMs, name: toolName, result: "cancelled" });
      notify(dependencies.observe, {
        callArguments,
        ...(call.capability === undefined
          ? {}
          : { capability: call.capability }),
        durationMs,
        input,
        kind: "aborted",
        toolDescription,
        toolName,
      });
      dependencies.log?.("photon.mcp.tool.event", {
        "mcp.result": "cancelled",
        "mcp.tool.name": toolName,
      });
    }
    throw error;
  }
  reportCompleted(call, dependencies, ended, elapsed());
  return ended.outcome;
}

export async function executeCapability(
  request: CapabilityExecutionRequest,
  dependencies: RuntimeDependencies
): Promise<CallToolResult | InputRequiredResult> {
  const { capability } = request.execution;
  const outcome = await observeCall(
    {
      attributes: {
        "http.request.method": capability.method,
        "http.route": capability.pathTemplate,
        "mcp.release.version": request.releaseIdentity,
      },
      callArguments: request.callArguments,
      capability,
      input: request.input,
      signal: request.signal,
      toolDescription: request.toolDescription,
      toolName: capability.operationId,
    },
    dependencies,
    () => executeCapabilityInner(request, dependencies)
  );
  if (toolErrorCode(outcome) === "upstream_contract_violation") {
    emit(
      dependencies,
      "photon.mcp.contract.violations",
      { "error.type": "upstream_contract_violation" },
      1
    );
    dependencies.log?.("photon.mcp.contract.event", {
      "error.type": "upstream_contract_violation",
      "mcp.result": "rejected",
    });
  }
  return clientResult(outcome);
}
