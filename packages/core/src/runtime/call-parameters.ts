/**
 * An argument a host adds to a tool. It describes the call itself, for
 * example why the caller made it, so it never reaches the tool's handler as
 * input: the server sets it apart before validation and hands its raw value to
 * the handler and to observers as a call argument.
 */
type CallParameter = Readonly<{
  /**
   * Lists the argument in each tool's advertised `required`. The runtime still
   * runs calls that omit it: a call parameter never decides whether a call
   * succeeds.
   */
  advertisedAsRequired: boolean;
  /** JSON Schema advertised for the value. The runtime does not enforce it. */
  schema: Readonly<Record<string, unknown>>;
}>;

/** Call parameters keyed by argument name. */
export type CallParameters = Readonly<Record<string, CallParameter>>;

/** The values a call supplied for its tool's call parameters, unvalidated. */
export type CallArguments = Readonly<Record<string, unknown>>;

/** A call's arguments with its call arguments set apart from the tool's input. */
export type ToolCall<Input = unknown> = Readonly<{
  callArguments: CallArguments;
  input: Input;
}>;

type JsonObject = Readonly<Record<string, unknown>>;

const branchKeywords = ["allOf", "anyOf", "oneOf"] as const;

function jsonObject(value: unknown): value is JsonObject {
  return value !== null && !Array.isArray(value) && typeof value === "object";
}

function branchesOf(schema: JsonObject): readonly JsonObject[] {
  return branchKeywords.flatMap((keyword) => {
    const value = schema[keyword];
    return Array.isArray(value) ? value.filter(jsonObject) : [];
  });
}

function closed(schema: JsonObject): boolean {
  return (
    schema.additionalProperties === false ||
    schema.unevaluatedProperties === false
  );
}

function withProperties(
  schema: JsonObject,
  properties: JsonObject,
  required: readonly string[]
): JsonObject {
  const current = Array.isArray(schema.required) ? schema.required : [];
  // Call parameters lead: they describe the call, the rest its input.
  return {
    ...schema,
    properties: {
      ...properties,
      ...(jsonObject(schema.properties) ? schema.properties : {}),
    },
    ...(current.length + required.length === 0
      ? {}
      : { required: [...current, ...required] }),
  };
}

// Closed branches would reject the added names, so they list them too; only
// the top level marks them required.
function advertised(schema: JsonObject, parameters: CallParameters) {
  const entries = Object.entries(parameters);
  const properties = Object.fromEntries(
    entries.map(([name, parameter]) => [name, parameter.schema])
  );
  const required = entries
    .filter(([, parameter]) => parameter.advertisedAsRequired)
    .map(([name]) => name);
  const result: Record<string, unknown> = withProperties(
    schema,
    properties,
    required
  );
  for (const keyword of branchKeywords) {
    const value = schema[keyword];
    if (Array.isArray(value)) {
      result[keyword] = value.map((branch: unknown) =>
        jsonObject(branch) && closed(branch)
          ? withProperties(branch, properties, [])
          : branch
      );
    }
  }
  return result;
}

/** @internal Sets a call's call arguments apart from the rest of its arguments. */
export function splitArguments(
  value: unknown,
  parameters: CallParameters
): ToolCall {
  if (!jsonObject(value)) {
    return { callArguments: {}, input: value };
  }
  const entries = Object.entries(value);
  const named = (name: string) => Object.hasOwn(parameters, name);
  return {
    callArguments: Object.fromEntries(entries.filter(([name]) => named(name))),
    input: Object.fromEntries(entries.filter(([name]) => !named(name))),
  };
}

/**
 * @internal The input schema a tool advertises: its own schema with the call
 * parameters added. A name the tool already declares, at the top or in a
 * branch, is a conflict and throws: the tool's own schema is the only list of
 * names it uses.
 */
export function advertisedInputSchema(
  schema: JsonObject,
  parameters: CallParameters
): JsonObject {
  const names = Object.keys(parameters);
  for (const part of [schema, ...branchesOf(schema)]) {
    const declared = jsonObject(part.properties) ? part.properties : {};
    for (const name of names) {
      if (Object.hasOwn(declared, name)) {
        throw new TypeError(`call_parameter_conflict: ${name}`);
      }
    }
  }
  return names.length === 0 ? schema : advertised(schema, parameters);
}
