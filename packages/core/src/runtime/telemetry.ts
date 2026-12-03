import type { Capability } from "../release.js";
import type { CallArguments } from "./call-parameters.js";
import type { Result } from "./execution/response.js";
import type { LifecycleDisposition } from "./execution/state.js";

export type ToolResult =
  | "complete"
  | "error"
  | "pending"
  | LifecycleDisposition;

/**
 * What an observer sees. Each tools/call ends in exactly one of:
 * - `completed`: the call ended with `outcome`; when the server itself failed
 *   during the call, that is an `internal_tool_error` result;
 * - `aborted`: the caller cancelled the call while the tool ran;
 * - `invalid_arguments`: refused before any tool ran, because the input
 *   failed the tool's schema;
 * - `unknown_tool`: the server serves no tool by that name.
 *
 * A known tool's events carry its name and the description tools/list shows;
 * a release's compiled tool adds the `capability` it ran. Each tools/list is
 * one `listed`, with the names it listed.
 */
export type RuntimeToolEvent =
  | Readonly<{
      callArguments: CallArguments;
      capability?: Capability;
      durationMs: number;
      input: unknown;
      kind: "completed";
      outcome: Result;
      result: ToolResult;
      toolDescription: string;
      toolName: string;
    }>
  | Readonly<{
      callArguments: CallArguments;
      capability?: Capability;
      durationMs: number;
      input: unknown;
      kind: "aborted";
      toolDescription: string;
      toolName: string;
    }>
  | Readonly<{
      callArguments: CallArguments;
      kind: "invalid_arguments";
      toolDescription: string;
      toolName: string;
    }>
  | Readonly<{
      kind: "unknown_tool";
      toolName: string;
    }>
  | Readonly<{
      kind: "listed";
      toolNames: readonly string[];
    }>;

export type ToolObserver = (event: RuntimeToolEvent) => void;

export interface Telemetry {
  readonly event: (
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    value?: number
  ) => void;
  readonly log: (
    name: string,
    attributes: Readonly<Record<string, unknown>>
  ) => void;
  readonly record: (
    event: Readonly<{
      durationMs?: number;
      name: string;
      result: string;
    }>
  ) => void;
  readonly span: <T>(
    name: string,
    attributes: Readonly<Record<string, unknown>>,
    callback: () => T | Promise<T>
  ) => Promise<T>;
}
