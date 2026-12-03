import type { RuntimeDependencies } from "./index.js";

/** @internal Counts a metric through the optional event sink. */
export function emit(
  dependencies: Pick<RuntimeDependencies, "event">,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  value?: number
): void {
  dependencies.event?.(name, attributes, value);
}

/** @internal Runs the callback inside a span when a span sink is set. */
export async function traced<T>(
  dependencies: Pick<RuntimeDependencies, "span">,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  callback: () => T | Promise<T>
): Promise<T> {
  return dependencies.span
    ? dependencies.span(name, attributes, callback)
    : await callback();
}
