export interface McpOptions {
  readonly enabled?: boolean;
}

/**
 * The behavior marks a producer publishes on an operation as
 * `x-photon-behavior`. Each maps one to one to an MCP tool annotation hint.
 */
export interface BehaviorMarks {
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
  readonly readOnly?: boolean;
}

const behaviorMarks = [
  "destructive",
  "idempotent",
  "openWorld",
  "readOnly",
] as const satisfies readonly (keyof BehaviorMarks)[];

const isBehaviorMark = (key: string): key is keyof BehaviorMarks =>
  (behaviorMarks as readonly string[]).includes(key);

/** @internal */
export function isMcpOperationAdmitted(
  options: McpOptions | undefined
): boolean {
  return options?.enabled !== false;
}

function invalidExtension(detail: string): never {
  throw new Error(`invalid_mcp_extension: ${detail}`);
}

function invalidBehavior(detail: string): never {
  throw new Error(`invalid_behavior_extension: ${detail}`);
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Reads `x-photon-mcp`, which says only whether the MCP server offers the
 * operation. A behavior mark there fails, so a mark is never silently lost:
 * the marks belong in `x-photon-behavior`.
 */
export function parseMcpExtension(
  value: unknown,
  operation: string
): McpOptions | undefined {
  if (value === undefined) {
    return;
  }
  if (!isObject(value)) {
    return invalidExtension(`x-photon-mcp on ${operation} must be an object`);
  }

  for (const [key, option] of Object.entries(value)) {
    if (isBehaviorMark(key)) {
      return invalidExtension(
        `x-photon-mcp on ${operation} has "${key}"; behavior marks belong in x-photon-behavior`
      );
    }
    if (key !== "enabled") {
      return invalidExtension(
        `x-photon-mcp on ${operation} has unknown key "${key}"`
      );
    }
    if (typeof option !== "boolean") {
      return invalidExtension(
        `x-photon-mcp.enabled on ${operation} must be a boolean`
      );
    }
  }

  return value as McpOptions;
}

/**
 * Reads `x-photon-behavior`. A mark it doesn't know is ignored, so a later
 * mark can't fail a compile; a known mark must be a boolean.
 */
export function parseBehaviorExtension(
  value: unknown,
  operation: string
): BehaviorMarks {
  if (value === undefined) {
    return {};
  }
  if (!isObject(value)) {
    return invalidBehavior(
      `x-photon-behavior on ${operation} must be an object`
    );
  }

  const marks: Partial<Record<keyof BehaviorMarks, boolean>> = {};
  for (const mark of behaviorMarks) {
    const option = value[mark];
    if (option === undefined) {
      continue;
    }
    if (typeof option !== "boolean") {
      return invalidBehavior(
        `x-photon-behavior.${mark} on ${operation} must be a boolean`
      );
    }
    marks[mark] = option;
  }
  return marks;
}
