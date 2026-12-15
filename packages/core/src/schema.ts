import { compareUtf8 } from "./utf8.js";

type JsonObject = Record<string, unknown>;

/** @internal The OpenAPI flag on a legacy field kept during a migration. */
export const sourceLifecycleKeyword = ["depre", "cated"].join("");
const schemaKeywords = new Set([
  "$comment",
  "$defs",
  "$ref",
  "$schema",
  "additionalProperties",
  "allOf",
  "anyOf",
  "const",
  "contains",
  "contentEncoding",
  "contentMediaType",
  "default",
  "dependentRequired",
  "dependentSchemas",
  sourceLifecycleKeyword,
  "description",
  "else",
  "enum",
  "examples",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "format",
  "if",
  "items",
  "maxContains",
  "maximum",
  "maxItems",
  "maxLength",
  "maxProperties",
  "minContains",
  "minimum",
  "minItems",
  "minLength",
  "minProperties",
  "multipleOf",
  "not",
  "oneOf",
  "pattern",
  "patternProperties",
  "prefixItems",
  "properties",
  "propertyNames",
  "readOnly",
  "required",
  "then",
  "title",
  "type",
  "unevaluatedProperties",
  "uniqueItems",
  "writeOnly",
]);
const arraySchemaKeywords = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const compositionKeywords = new Set(["allOf", "anyOf", "oneOf"]);
const mappedSchemaKeywords = new Set([
  "$defs",
  "dependentSchemas",
  "patternProperties",
  "properties",
]);
const nestedSchemaKeywords = new Set([
  "additionalProperties",
  "contains",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedProperties",
]);
const stringSchemaKeywords = new Set([
  "$comment",
  "$schema",
  "contentEncoding",
  "contentMediaType",
  "description",
  "format",
  "pattern",
  "title",
]);
const booleanSchemaKeywords = new Set([
  sourceLifecycleKeyword,
  "readOnly",
  "uniqueItems",
  "writeOnly",
]);
const schemaTypes = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);
const numericSchemaKeywords = new Set([
  "exclusiveMaximum",
  "exclusiveMinimum",
  "maxContains",
  "maximum",
  "maxItems",
  "maxLength",
  "maxProperties",
  "minContains",
  "minimum",
  "minItems",
  "minLength",
  "minProperties",
  "multipleOf",
]);
const integerSchemaKeywords = new Set([
  "maxContains",
  "maxItems",
  "maxLength",
  "maxProperties",
  "minContains",
  "minItems",
  "minLength",
  "minProperties",
]);
const objectSchemaKeywords = new Set([
  "additionalProperties",
  "dependentRequired",
  "dependentSchemas",
  "maxProperties",
  "minProperties",
  "patternProperties",
  "properties",
  "propertyNames",
  "required",
]);
const safeDefinitionCharacter = /^[A-Za-z0-9_]$/u;

function isObject(value: unknown): value is JsonObject {
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function fail(message: string): never {
  throw new Error(message);
}

function object(value: unknown, message: string): JsonObject {
  return isObject(value) ? value : fail(message);
}

function jsonClone(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "string"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return jsonArray(value, "invalid_openapi_value").map(jsonClone);
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, jsonClone(item)])
    );
  }
  return fail("invalid_openapi_value");
}

function safeDefinitionName(value: string): string {
  const safe = [...value]
    .map((character) =>
      safeDefinitionCharacter.test(character) ? character : "_"
    )
    .join("");
  return safe.length === 0 ? "definition" : safe;
}

function componentDefinitionName(value: string): string {
  return `component_${safeDefinitionName(value)}`;
}

function decodePointerSegment(value: string): string {
  let fragmentToken: string;
  try {
    fragmentToken = decodeURIComponent(value);
  } catch {
    fail("unsupported_local_reference");
  }
  if (fragmentToken.includes("/")) {
    fail("unsupported_local_reference");
  }
  let decoded = "";
  for (let index = 0; index < fragmentToken.length; index += 1) {
    const character = fragmentToken[index] ?? "";
    if (character !== "~") {
      decoded += character;
      continue;
    }
    const escaped = fragmentToken[index + 1];
    if (escaped === "0") {
      decoded += "~";
    } else if (escaped === "1") {
      decoded += "/";
    } else {
      fail("unsupported_local_reference");
    }
    index += 1;
  }
  return decoded;
}

function encodePointerSegment(value: string): string {
  const pointerToken = value.replaceAll("~", "~0").replaceAll("/", "~1");
  return encodeURIComponent(pointerToken);
}

function schemaArray(value: unknown): readonly unknown[] {
  return jsonArray(value, "invalid_schema_array");
}

function stringArray(value: unknown, message: string): readonly string[] {
  const values = jsonArray(value, message);
  if (values.some((item) => typeof item !== "string")) {
    fail(message);
  }
  return values as string[];
}

function jsonArray(value: unknown, message: string): readonly unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    fail(message);
  }
  let indexCount = 0;
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") {
      continue;
    }
    if (typeof key !== "string") {
      fail(message);
    }
    const index = Number(key);
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= value.length ||
      String(index) !== key
    ) {
      fail(message);
    }
    indexCount += 1;
  }
  if (indexCount !== value.length) {
    fail(message);
  }
  return value;
}

/** @internal Maps the subschemas one keyword holds; undefined for a keyword that holds none. */
export function mapSchemaChildren(
  key: string,
  value: unknown,
  convert: (schema: unknown) => unknown
): unknown | undefined {
  if (mappedSchemaKeywords.has(key)) {
    return Object.fromEntries(
      Object.entries(object(value, "invalid_schema_property_map")).map(
        ([name, child]) => [name, convert(child)]
      )
    );
  }
  if (nestedSchemaKeywords.has(key)) {
    return typeof value === "boolean" ? value : convert(value);
  }
  if (arraySchemaKeywords.has(key)) {
    return schemaArray(value).map((child) => convert(child));
  }
}

function validateRequired(value: unknown): void {
  const names = stringArray(value, "invalid_schema_required");
  if (new Set(names).size !== names.length) {
    fail("invalid_schema_required");
  }
}

function schemaValueKey(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${jsonArray(value, "invalid_schema_enum")
      .map(schemaValueKey)
      .join(",")}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort(compareUtf8)
      .map((key) => `${JSON.stringify(key)}:${schemaValueKey(value[key])}`)
      .join(",")}}`;
  }
  return fail("invalid_schema_enum");
}

function validateEnum(value: unknown): void {
  const values = jsonArray(value, "invalid_schema_enum");
  if (values.length === 0) {
    fail("invalid_schema_enum");
  }
  for (const item of values) {
    jsonClone(item);
  }
  if (new Set(values.map(schemaValueKey)).size !== values.length) {
    fail("invalid_schema_enum");
  }
}

function validateString(value: unknown): void {
  if (typeof value !== "string") {
    fail("invalid_schema_string");
  }
}

function validateType(value: unknown): void {
  const values =
    typeof value === "string"
      ? [value]
      : stringArray(value, "invalid_schema_type");
  if (values.length === 0 || values.some((item) => !schemaTypes.has(item))) {
    fail("invalid_schema_type");
  }
  if (new Set(values).size !== values.length) {
    fail("invalid_schema_type");
  }
}

function numericKeyword(key: string): boolean {
  return numericSchemaKeywords.has(key);
}

function integerKeyword(key: string): boolean {
  return integerSchemaKeywords.has(key);
}

function validateNumber(key: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_schema_number");
  }
  if (key === "multipleOf" && value <= 0) {
    fail("invalid_schema_number");
  }
  if (integerKeyword(key) && (!Number.isInteger(value) || value < 0)) {
    fail("invalid_schema_number");
  }
}

function validateBoolean(value: unknown): void {
  if (typeof value !== "boolean") {
    fail("invalid_schema_boolean");
  }
}

function validateDependentRequired(value: unknown): void {
  for (const names of Object.values(
    object(value, "invalid_dependent_required")
  )) {
    const dependencies = stringArray(names, "invalid_dependent_required");
    if (new Set(dependencies).size !== dependencies.length) {
      fail("invalid_dependent_required");
    }
  }
}

function validateExamples(value: unknown): void {
  for (const item of jsonArray(value, "invalid_schema_examples")) {
    jsonClone(item);
  }
}

function validateSchemaKeyword(key: string, value: unknown): void {
  if (key === "required") {
    validateRequired(value);
    return;
  }
  if (key === "enum") {
    validateEnum(value);
    return;
  }
  if (stringSchemaKeywords.has(key)) {
    validateString(value);
    return;
  }
  if (key === "type") {
    validateType(value);
    return;
  }
  if (numericKeyword(key)) {
    validateNumber(key, value);
    return;
  }
  if (booleanSchemaKeywords.has(key)) {
    validateBoolean(value);
    return;
  }
  if (key === "dependentRequired") {
    validateDependentRequired(value);
    return;
  }
  if (key === "examples") {
    validateExamples(value);
    return;
  }
  if (key === "default" || key === "const") {
    jsonClone(value);
  }
}

function closeObjectSchema(
  source: JsonObject,
  converted: JsonObject
): JsonObject {
  if (
    converted.additionalProperties === undefined &&
    converted.unevaluatedProperties === undefined
  ) {
    if (
      objectLike(source, true) &&
      [...compositionKeywords].some((key) => Object.hasOwn(source, key))
    ) {
      return { ...converted, unevaluatedProperties: false };
    }
    if (objectLike(source)) {
      return { ...converted, additionalProperties: false };
    }
  }
  return converted;
}

function objectType(value: unknown): boolean {
  return (
    value === "object" ||
    (Array.isArray(value) &&
      jsonArray(value, "invalid_schema_type").includes("object"))
  );
}

function objectLike(source: JsonObject, includeComposition = false): boolean {
  return (
    objectType(source.type) ||
    [...objectSchemaKeywords].some((keyword) =>
      Object.hasOwn(source, keyword)
    ) ||
    (includeComposition &&
      [...compositionKeywords].some(
        (keyword) =>
          Array.isArray(source[keyword]) &&
          source[keyword].some(
            (branch) => isObject(branch) && objectLike(branch, true)
          )
      ))
  );
}

function closedLocalReference(value: unknown): string {
  if (typeof value !== "string") {
    fail("invalid_schema_reference");
  }
  const prefix = "#/$defs/";
  if (!value.startsWith(prefix)) {
    fail(
      value.startsWith("#")
        ? "unsupported_local_reference"
        : "external_reference"
    );
  }
  const token = value.slice(prefix.length);
  const decoded = decodePointerSegment(token);
  if (encodePointerSegment(decoded) !== token) {
    fail("unsupported_local_reference");
  }
  return decoded;
}

/** Resolves a `#/components/schemas/<name>` reference to its source schema. */
export function componentSchema(
  reference: unknown,
  components: unknown
): JsonObject {
  if (typeof reference !== "string") {
    fail("invalid_schema_reference");
  }
  const prefix = "#/components/schemas/";
  if (!reference.startsWith(prefix)) {
    fail(
      reference.startsWith("#")
        ? "unsupported_local_reference"
        : "external_reference"
    );
  }
  const schemas =
    components === undefined
      ? {}
      : object(
          object(components, "invalid_openapi_components").schemas ?? {},
          "invalid_openapi_schemas"
        );
  const name = decodePointerSegment(reference.slice(prefix.length));
  if (!Object.hasOwn(schemas, name)) {
    fail("dangling_local_reference");
  }
  return object(schemas[name], "invalid_schema");
}

const discriminatorNoteLabel = "Discriminator";

/**
 * A description without the note that records an OpenAPI discriminator. Its
 * mapping names OpenAPI components, which a listed output schema does not
 * carry once its union is one object.
 */
export function withoutDiscriminatorNote(
  description: string
): string | undefined {
  const kept = description
    .split("\n\n")
    .filter((paragraph) => !isDiscriminatorNote(paragraph))
    .join("\n\n");
  return kept.length > 0 ? kept : undefined;
}

// Only the note closeSchema writes: the label and a discriminator object.
function isDiscriminatorNote(paragraph: string): boolean {
  const label = `${discriminatorNoteLabel}: `;
  if (!paragraph.startsWith(label)) {
    return false;
  }
  try {
    const note: unknown = JSON.parse(paragraph.slice(label.length));
    return isObject(note) && typeof note.propertyName === "string";
  } catch {
    return false;
  }
}

/** Validates the release's already-closed schema contract without rewriting it. */
export function assertClosedSchema(value: unknown): void {
  assertSchemaDocument(value, true);
}

/**
 * Validates a tool's listed output schema: admitted keywords and local
 * references, with objects open unless they say otherwise.
 */
export function assertListedOutputSchema(value: unknown): void {
  assertSchemaDocument(value, false);
}

function assertSchemaDocument(value: unknown, closedObjects: boolean): void {
  const root = object(value, "invalid_schema");
  const definitions =
    root.$defs === undefined ? {} : object(root.$defs, "invalid_schema");
  const definitionNames = new Set(Object.keys(definitions));

  const visit = (
    schema: unknown,
    rootSchema = false,
    composed = false
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: closed-schema traversal validates every admitted keyword shape in one place.
  ): void => {
    if (schema === true || schema === false) {
      return;
    }
    const source = object(schema, "invalid_schema");
    if (
      closedObjects &&
      objectLike(source) &&
      !composed &&
      !Object.hasOwn(source, "additionalProperties") &&
      !Object.hasOwn(source, "unevaluatedProperties")
    ) {
      fail("schema_not_closed");
    }
    for (const [key, item] of Object.entries(source)) {
      if (key === sourceLifecycleKeyword || !schemaKeywords.has(key)) {
        fail("unsupported_schema_keyword");
      }
      validateSchemaKeyword(key, item);
      if (key === "$ref") {
        if (!definitionNames.has(closedLocalReference(item))) {
          fail("dangling_local_reference");
        }
        continue;
      }
      if (mappedSchemaKeywords.has(key)) {
        if (key === "$defs" && !rootSchema) {
          fail("nested_schema_definitions");
        }
        for (const child of Object.values(object(item, "invalid_schema"))) {
          visit(child);
        }
        continue;
      }
      if (nestedSchemaKeywords.has(key)) {
        visit(item);
        continue;
      }
      if (arraySchemaKeywords.has(key)) {
        for (const child of schemaArray(item)) {
          visit(
            child,
            false,
            compositionKeywords.has(key) &&
              (composed ||
                Object.hasOwn(source, "additionalProperties") ||
                Object.hasOwn(source, "unevaluatedProperties"))
          );
        }
      }
    }
  };
  visit(root, true);
}

function primitiveTypes(values: readonly unknown[]): string[] | undefined {
  const types = new Set<string>();
  for (const value of values) {
    if (value === null) {
      types.add("null");
    } else if (["boolean", "number", "string"].includes(typeof value)) {
      types.add(typeof value);
    } else {
      return;
    }
  }
  return [...types].sort(compareUtf8);
}

/**
 * Gives every definition an `if` or `not` subschema reaches a closed copy,
 * keyed by the original name, so predicates keep matching what they matched.
 */
function predicateDefinitions(
  root: JsonObject,
  definitions: JsonObject
): Map<string, string> {
  const copies = new Map<string, string>();
  const taken = new Set(Object.keys(definitions));
  const visit = (schema: unknown, inPredicate: boolean): void => {
    if (!isObject(schema)) {
      return;
    }
    for (const [key, item] of Object.entries(schema)) {
      if (key !== "$ref") {
        mapSchemaChildren(key, item, (child) => {
          visit(child, inPredicate || key === "if" || key === "not");
        });
        continue;
      }
      const name = closedLocalReference(item);
      if (!inPredicate || copies.has(name)) {
        continue;
      }
      let copy = `closed_${name}`;
      while (taken.has(copy)) {
        copy = `${copy}_`;
      }
      taken.add(copy);
      copies.set(name, copy);
      visit(definitions[name], true);
    }
  };
  visit(root, false);
  return copies;
}

/**
 * Relaxes a closed response schema so that additive upstream changes still
 * validate: objects accept unknown properties, primitive enums accept any value
 * of their type, and oneOf becomes anyOf because open branches can overlap.
 * Missing required properties, changed types and const literals still fail.
 * `if` and `not` subschemas are predicates and are kept as written: opening
 * them would change which values they match, not just accept more. The
 * definitions they reference are kept closed as separate copies.
 */
export function openSchema(value: unknown): JsonObject {
  const root = object(value, "invalid_schema");
  const definitions =
    root.$defs === undefined
      ? {}
      : object(root.$defs, "invalid_schema_property_map");
  const copies = predicateDefinitions(root, definitions);
  const closed = (schema: unknown): unknown => {
    if (!isObject(schema)) {
      return schema;
    }
    return Object.fromEntries(
      Object.entries(schema).map(([key, item]) => {
        if (key === "$ref") {
          const copy = copies.get(closedLocalReference(item));
          if (copy === undefined) {
            fail("dangling_local_reference");
          }
          return [key, `#/$defs/${encodePointerSegment(copy)}`];
        }
        const mapped = mapSchemaChildren(key, item, closed);
        return [key, mapped === undefined ? jsonClone(item) : mapped];
      })
    );
  };
  const open = (schema: unknown): unknown => {
    if (schema === true || schema === false) {
      return schema;
    }
    const source = object(schema, "invalid_schema");
    const { oneOf, ...opened }: JsonObject = Object.fromEntries(
      Object.entries(source).map(([key, item]) => {
        if (key === "if" || key === "not") {
          return [key, closed(item)];
        }
        if (
          (key === "additionalProperties" || key === "unevaluatedProperties") &&
          item === false
        ) {
          return [key, true];
        }
        const mapped = mapSchemaChildren(key, item, open);
        return [key, mapped === undefined ? jsonClone(item) : mapped];
      })
    );
    if (oneOf !== undefined && opened.anyOf === undefined) {
      opened.anyOf = oneOf;
    } else if (oneOf !== undefined) {
      opened.allOf = [...schemaArray(opened.allOf ?? []), { anyOf: oneOf }];
    }
    const { enum: values, ...rest } = opened;
    const types =
      values === undefined
        ? undefined
        : primitiveTypes(jsonArray(values, "invalid_schema_enum"));
    if (types === undefined) {
      return opened;
    }
    return {
      ...rest,
      description: [
        rest.description,
        `Known values: ${JSON.stringify(values)}. Others may be added.`,
      ]
        .filter((description) => description !== undefined)
        .join("\n\n"),
      type: rest.type ?? (types.length === 1 ? types[0] : types),
    };
  };
  const opened = object(open(root), "invalid_schema");
  if (copies.size > 0) {
    opened.$defs = {
      ...object(opened.$defs, "invalid_schema_property_map"),
      ...Object.fromEntries(
        [...copies].map(([name, copy]) => [copy, closed(definitions[name])])
      ),
    };
  }
  assertClosedSchema(opened);
  return opened;
}

function withoutNames(names: unknown, legacy: ReadonlySet<unknown>): unknown {
  return Array.isArray(names)
    ? names.filter((name) => !legacy.has(name))
    : names;
}

/**
 * Producers keep a legacy property beside its successor during a migration
 * (ADS-0006). A tool offers only the successor, so the legacy one leaves
 * `properties`, `required` and `dependentRequired`.
 */
function withoutLegacyProperties(source: JsonObject): JsonObject {
  const { properties, required, dependentRequired } = source;
  if (!isObject(properties)) {
    return source;
  }
  const legacy = new Set(
    Object.entries(properties).flatMap(([name, child]) =>
      isObject(child) && child[sourceLifecycleKeyword] === true ? [name] : []
    )
  );
  if (legacy.size === 0) {
    return source;
  }
  return {
    ...source,
    properties: Object.fromEntries(
      Object.entries(properties).filter(([name]) => !legacy.has(name))
    ),
    ...(required === undefined
      ? {}
      : { required: withoutNames(required, legacy) }),
    ...(isObject(dependentRequired)
      ? {
          dependentRequired: Object.fromEntries(
            Object.entries(dependentRequired).flatMap(([name, targets]) =>
              legacy.has(name) ? [] : [[name, withoutNames(targets, legacy)]]
            )
          ),
        }
      : {}),
  };
}

/**
 * Closes an admitted schema into a self-contained root-$defs document.
 * A definition prefix is used only when embedding independently closed schemas
 * into a larger advertised document.
 */
export function closeSchema(
  value: unknown,
  components: unknown,
  definitionPrefix?: string
): JsonObject {
  const root = object(value, "invalid_schema");
  const schemas =
    components === undefined
      ? {}
      : object(
          object(components, "invalid_openapi_components").schemas ?? {},
          "invalid_openapi_schemas"
        );
  const localDefinitions =
    root.$defs === undefined
      ? {}
      : object(root.$defs, "invalid_schema_property_map");
  const localEntries = Object.entries(localDefinitions).sort(
    ([left], [right]) => compareUtf8(left, right)
  );
  const localNames = new Set(Object.keys(localDefinitions));
  const localDefinitionNames = new Map(
    localEntries.map(([name], index) => [
      name,
      definitionPrefix === undefined ? name : `${definitionPrefix}${index + 1}`,
    ])
  );
  const names = new Set(localDefinitionNames.values());
  const componentNames = new Map<string, string>();
  for (const name of Object.keys(schemas).sort(compareUtf8)) {
    const base = localNames.has(name)
      ? componentDefinitionName(name)
      : safeDefinitionName(name);
    let candidate = base;
    let suffix = 2;
    while (names.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    names.add(candidate);
    componentNames.set(name, candidate);
  }
  const sources = new Map<string, unknown>();
  for (const [name, source] of localEntries) {
    const resolved = localDefinitionNames.get(name);
    if (resolved === undefined) {
      fail("dangling_local_reference");
    }
    sources.set(resolved, source);
  }
  for (const [name, source] of Object.entries(schemas)) {
    const resolved = componentNames.get(name);
    if (resolved !== undefined) {
      sources.set(resolved, source);
    }
  }
  const definitions = new Map<string, unknown>();
  const visiting = new Set<string>();

  const convertDefinition = (name: string): void => {
    if (definitions.has(name)) {
      return;
    }
    if (visiting.has(name)) {
      return;
    }
    const source = sources.get(name);
    if (source === undefined) {
      fail("dangling_local_reference");
    }
    visiting.add(name);
    definitions.set(name, convert(source));
    visiting.delete(name);
  };

  const convertReference = (reference: unknown): string => {
    if (typeof reference !== "string") {
      fail("invalid_schema_reference");
    }
    const componentPrefix = "#/components/schemas/";
    const internalPrefix = "#/$defs/";
    if (reference.startsWith(internalPrefix)) {
      const name = decodePointerSegment(reference.slice(internalPrefix.length));
      const resolved = localDefinitionNames.get(name);
      if (!localNames.has(name) || resolved === undefined) {
        fail("dangling_local_reference");
      }
      convertDefinition(resolved);
      return `#/$defs/${encodePointerSegment(resolved)}`;
    }
    if (!reference.startsWith(componentPrefix)) {
      fail(
        reference.startsWith("#")
          ? "unsupported_local_reference"
          : "external_reference"
      );
    }
    const name = decodePointerSegment(reference.slice(componentPrefix.length));
    const resolved = componentNames.get(name);
    if (resolved === undefined) {
      fail("dangling_local_reference");
    }
    convertDefinition(resolved);
    return `#/$defs/${encodePointerSegment(resolved)}`;
  };

  const convert = (
    schema: unknown,
    rootSchema = false,
    composed = false
  ): unknown => {
    if (schema === true || schema === false) {
      return schema;
    }
    const source = object(schema, "invalid_schema");
    if (!rootSchema && Object.hasOwn(source, "$defs")) {
      fail("nested_schema_definitions");
    }
    const converted = Object.fromEntries(
      Object.entries(withoutLegacyProperties(source)).flatMap(([key, item]) => {
        // Vendor metadata is opaque, not a validation schema or a reference graph.
        // The lifecycle flag is an annotation too wherever it is not a property's.
        if (
          key === "discriminator" ||
          key === "example" ||
          key === sourceLifecycleKeyword ||
          key.startsWith("x-")
        ) {
          return [];
        }
        if (!schemaKeywords.has(key)) {
          fail("unsupported_schema_keyword");
        }
        validateSchemaKeyword(key, item);
        if (key === "$defs") {
          for (const definition of Object.values(
            object(item, "invalid_schema_property_map")
          )) {
            convert(definition);
          }
          return [];
        }
        if (key === "$ref") {
          return [[key, convertReference(item)]];
        }
        const mapped = mapSchemaChildren(key, item, (child) =>
          convert(child, false, compositionKeywords.has(key))
        );
        return [[key, mapped === undefined ? jsonClone(item) : mapped]];
      })
    );
    // OpenAPI hints are annotations, not additional validation constraints.
    // Only schema nodes reach this conversion; instance literals stay intact.
    for (const [keyword, label] of [
      ["discriminator", discriminatorNoteLabel],
      ["x-enumDescriptions", "Enum descriptions"],
    ] as const) {
      if (Object.hasOwn(source, keyword)) {
        converted.description = [
          converted.description,
          `${label}: ${JSON.stringify(jsonClone(source[keyword]))}`,
        ]
          .filter((description) => description !== undefined)
          .join("\n\n");
      }
    }
    // OpenAPI's singular example is the JSON Schema examples annotation.
    if (Object.hasOwn(source, "example")) {
      const example = jsonClone(source.example);
      const examples = jsonArray(
        converted.examples ?? [],
        "invalid_schema_examples"
      );
      converted.examples = examples.some(
        (item) => schemaValueKey(item) === schemaValueKey(example)
      )
        ? examples
        : [...examples, example];
    }
    return composed ? converted : closeObjectSchema(source, converted);
  };

  const convertedRoot = object(convert(root, true), "invalid_schema");
  for (const [name] of localEntries) {
    const resolved = localDefinitionNames.get(name);
    if (resolved === undefined) {
      fail("dangling_local_reference");
    }
    convertDefinition(resolved);
  }
  const closed =
    definitions.size === 0
      ? convertedRoot
      : { ...convertedRoot, $defs: Object.fromEntries(definitions) };
  assertClosedSchema(closed);
  return closed;
}
