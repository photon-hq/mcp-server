import { mapSchemaChildren, withoutDiscriminatorNote } from "../schema.js";
import { compareUtf8 } from "../utf8.js";
import { canonicalJson } from "./release-snapshot.js";

type JsonObject = Record<string, unknown>;

const definitionPrefix = "#/$defs/";

// A field merged from more fixed values than this reads as its type alone.
const fixedValueLimit = 10;

// What a reader of a tool's output learns from: its shape, field names, types,
// formats, fixed values and descriptions. Length, range and pattern limits,
// predicates and examples only check or illustrate values the runtime already
// checks against the full response schema, so a listed schema leaves them out.
const shapeKeywords = new Set([
  "$ref",
  "additionalProperties",
  "allOf",
  "anyOf",
  "const",
  "description",
  "enum",
  "format",
  "items",
  "oneOf",
  "patternProperties",
  "prefixItems",
  "properties",
  "required",
  "type",
]);
const valueKeywords = new Set(["const", "description", "enum", "type"]);
const notObjectShapeKeywords = [
  "$ref",
  "allOf",
  "anyOf",
  "const",
  "enum",
  "items",
  "prefixItems",
];

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function same(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function distinct(values: readonly unknown[]): unknown[] {
  const seen = new Map<string, unknown>();
  for (const value of values) {
    const key = canonicalJson(value);
    if (!seen.has(key)) {
      seen.set(key, value);
    }
  }
  return [...seen.values()];
}

function types(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function typeValue(names: readonly string[]): string | string[] {
  const sorted = [...new Set(names)].sort(compareUtf8);
  return sorted.length === 1 ? (sorted[0] as string) : sorted;
}

function definitionName(reference: unknown): string | undefined {
  if (
    typeof reference !== "string" ||
    !reference.startsWith(definitionPrefix)
  ) {
    return;
  }
  return decodeURIComponent(reference.slice(definitionPrefix.length))
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
}

function definitionReference(name: string): string {
  return `${definitionPrefix}${encodeURIComponent(
    name.replaceAll("~", "~0").replaceAll("/", "~1")
  )}`;
}

// A schema that accepts every value, so it says nothing.
function acceptsAll(schema: unknown): boolean {
  return (
    schema === true ||
    (isObject(schema) &&
      Object.keys(schema).every((key) => key === "description"))
  );
}

// Every paragraph of every description, once each and in order, so merging
// shapes keeps all of the API's text.
function mergeDescriptions(values: readonly unknown[]): string | undefined {
  const paragraphs = new Set<string>();
  for (const value of values) {
    if (typeof value === "string") {
      for (const paragraph of value.split("\n\n")) {
        if (paragraph.length > 0) {
          paragraphs.add(paragraph);
        }
      }
    }
  }
  return paragraphs.size === 0 ? undefined : [...paragraphs].join("\n\n");
}

function descriptionOf(schema: unknown): unknown {
  return isObject(schema) ? schema.description : undefined;
}

function described(description: string | undefined): JsonObject {
  return description === undefined ? {} : { description };
}

// A field whose schema accepts nothing is one the response never carries.
function forbidden(schema: unknown): boolean {
  return (
    schema === false ||
    (isObject(schema) && (schema.not === true || same(schema.not, {})))
  );
}

function isNullSchema(schema: unknown): boolean {
  return (
    isObject(schema) &&
    schema.type === "null" &&
    Object.keys(schema).every((key) => key === "type" || key === "description")
  );
}

function objectShape(schema: unknown): schema is JsonObject {
  return (
    isObject(schema) &&
    (schema.type === "object" || isObject(schema.properties)) &&
    !notObjectShapeKeywords.some((key) => Object.hasOwn(schema, key))
  );
}

// Maps a schema's subschemas, never the literal values a keyword such as
// const or enum holds.
function mapSchema(
  schema: unknown,
  convert: (child: unknown) => unknown
): unknown {
  if (!isObject(schema)) {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      mapSchemaChildren(key, value, convert) ?? value,
    ])
  );
}

// One union per schema: oneOf reads as anyOf, since listed objects are open
// and their branches can overlap, and a branch that accepts every value makes
// its union say nothing.
// An alternative that shows fields or names a definition documents a shape
// worth listing even where another alternative accepts every value.
function documentsShape(branch: unknown): boolean {
  return (
    isObject(branch) &&
    !acceptsAll(branch) &&
    (isObject(branch.properties) || typeof branch.$ref === "string")
  );
}

function withOneUnion(schema: JsonObject): JsonObject {
  const { anyOf, oneOf, ...rest } = schema;
  const unions = [anyOf, oneOf].filter((branches): branches is unknown[] =>
    Array.isArray(branches)
  );
  // A union with a branch that accepts every value constrains nothing: it
  // keeps only the alternatives that document a shape, beside an open one,
  // and the descriptions of the rest.
  const dropped: unknown[] = [];
  const kept = unions.flatMap((branches) => {
    if (!branches.some(acceptsAll)) {
      return [branches];
    }
    const documented = branches.filter(documentsShape);
    dropped.push(...branches.filter((branch) => !documented.includes(branch)));
    return documented.length === 0 ? [] : [[{}, ...documented]];
  });
  const { description, ...others } = rest;
  return withUnions(
    {
      ...others,
      ...described(
        mergeDescriptions([description, ...dropped.map(descriptionOf)])
      ),
    },
    kept
  );
}

function withUnions(
  rest: JsonObject,
  unions: readonly unknown[][]
): JsonObject {
  const [first, second] = unions;
  if (first === undefined) {
    return rest;
  }
  if (second === undefined) {
    return { ...rest, anyOf: first };
  }
  return {
    ...rest,
    allOf: [
      ...(Array.isArray(rest.allOf) ? rest.allOf : []),
      { anyOf: first },
      { anyOf: second },
    ],
  };
}

function stripKeyword(
  key: string,
  value: unknown,
  omitted: ReadonlySet<string>
): unknown {
  switch (key) {
    case "properties":
      return Object.fromEntries(
        Object.entries(value as JsonObject)
          .filter(([name]) => !omitted.has(name))
          .map(([name, child]) => [name, strip(child)])
      );
    case "required": {
      const names = (value as string[]).filter((name) => !omitted.has(name));
      return names.length > 0 ? names : undefined;
    }
    // false and true only close or reopen an object, which every listed
    // object already is; a schema of extension members is part of the API
    // and stays, even when it admits any value.
    case "additionalProperties":
      return isObject(value) ? strip(value) : undefined;
    case "items": {
      const child = isObject(value) ? strip(value) : undefined;
      return isObject(child) && Object.keys(child).length > 0
        ? child
        : undefined;
    }
    case "patternProperties":
      return Object.fromEntries(
        Object.entries(value as JsonObject).map(([pattern, child]) => [
          pattern,
          strip(child),
        ])
      );
    case "allOf": {
      const parts = (value as unknown[])
        .map(strip)
        .filter((part) => !acceptsAll(part));
      return parts.length > 0 ? parts : undefined;
    }
    case "anyOf":
    case "oneOf":
    case "prefixItems":
      return (value as unknown[]).map(strip);
    case "description":
      return typeof value === "string"
        ? withoutDiscriminatorNote(value)
        : value;
    default:
      return value;
  }
}

const jsonTypes = ["array", "boolean", "null", "number", "object", "string"];

// Whether a schema accepts any JSON value, given the definitions that do.
function acceptsAnyJson(
  schema: unknown,
  anyValue: ReadonlySet<string>
): boolean {
  if (acceptsAll(schema)) {
    return true;
  }
  if (!isObject(schema)) {
    return false;
  }
  const reference = definitionName(schema.$ref);
  if (reference !== undefined) {
    return (
      anyValue.has(reference) &&
      Object.keys(schema).every(
        (key) => key === "$ref" || key === "description"
      )
    );
  }
  if (
    !Array.isArray(schema.anyOf) ||
    Object.keys(schema).some((key) => key !== "anyOf" && key !== "description")
  ) {
    return false;
  }
  const covered = new Set<string>();
  for (const branch of schema.anyOf) {
    const unconstrained =
      isObject(branch) &&
      Object.entries(branch).every(
        ([key, value]) =>
          key === "type" ||
          key === "description" ||
          ((key === "items" || key === "additionalProperties") &&
            acceptsAnyJson(value, anyValue))
      );
    if (unconstrained) {
      for (const name of types(branch.type)) {
        covered.add(name);
      }
    }
  }
  return jsonTypes.every((name) => covered.has(name));
}

// The definitions that accept any JSON value, such as a recursive JSON value
// type: a field typed by one says only that it holds some value.
function anyValueDefinitions(
  definitions: ReadonlyMap<string, unknown>
): Set<string> {
  let names = new Set(definitions.keys());
  for (;;) {
    const kept = new Set(
      [...names].filter((name) => acceptsAnyJson(definitions.get(name), names))
    );
    if (kept.size === names.size) {
      return kept;
    }
    names = kept;
  }
}

function withoutReferences(
  schema: unknown,
  names: ReadonlySet<string>
): unknown {
  const converted = mapSchema(schema, (child) =>
    withoutReferences(child, names)
  );
  const name = isObject(schema) ? definitionName(schema.$ref) : undefined;
  if (name === undefined || !names.has(name) || !isObject(converted)) {
    return converted;
  }
  const { $ref: _reference, ...rest } = converted;
  return rest;
}

function strip(schema: unknown): unknown {
  if (!isObject(schema)) {
    return schema;
  }
  const omitted = new Set(
    Object.entries(isObject(schema.properties) ? schema.properties : {})
      .filter(([, child]) => forbidden(child))
      .map(([name]) => name)
  );
  const kept: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    const stripped = shapeKeywords.has(key)
      ? stripKeyword(key, value, omitted)
      : undefined;
    if (stripped !== undefined) {
      kept[key] = stripped;
    }
  }
  // An allOf part that only describes adds its text to the schema it joins.
  const partDescriptions = Array.isArray(schema.allOf)
    ? schema.allOf.map(strip).filter(acceptsAll).map(descriptionOf)
    : [];
  const { description, ...others } = kept;
  return withOneUnion({
    ...others,
    ...described(mergeDescriptions([description, ...partDescriptions])),
  });
}

// Puts a schema's own keywords and the one shape its union became together.
function combine(outer: JsonObject, inner: unknown): unknown {
  if (!isObject(inner)) {
    return Object.keys(outer).length === 0
      ? inner
      : { ...outer, allOf: [inner] };
  }
  const conflict = Object.keys(outer).some(
    (key) =>
      key !== "description" &&
      Object.hasOwn(inner, key) &&
      !same(outer[key], inner[key])
  );
  if (conflict) {
    return {
      ...outer,
      allOf: [...(Array.isArray(outer.allOf) ? outer.allOf : []), inner],
    };
  }
  const { description: _outer, ...outerRest } = outer;
  const { description: _inner, ...innerRest } = inner;
  return {
    ...innerRest,
    ...outerRest,
    ...described(mergeDescriptions([outer.description, inner.description])),
  };
}

function valueOnly(schema: unknown): schema is JsonObject {
  return (
    isObject(schema) &&
    Object.keys(schema).every((key) => valueKeywords.has(key))
  );
}

function nullable(options: readonly unknown[]): unknown[] {
  const [only] = options;
  if (options.length !== 1 || !valueOnly(only)) {
    return [...options, { type: "null" }];
  }
  const { const: fixed, enum: values, type, ...rest } = only;
  const listed =
    fixed === undefined ? (values as unknown[] | undefined) : [fixed];
  if (listed === undefined && type === undefined) {
    return [...options, { type: "null" }];
  }
  return [
    {
      ...rest,
      ...(listed === undefined ? {} : { enum: distinct([...listed, null]) }),
      ...(type === undefined
        ? {}
        : { type: typeValue([...types(type), "null"]) }),
    },
  ];
}

interface ValueGroups {
  // Fixed values and their descriptions, by declared type ("" when none).
  readonly fixed: Map<string, { descriptions: unknown[]; values: unknown[] }>;
  readonly plain: string[];
  readonly plainDescriptions: unknown[];
  readonly rest: unknown[];
}

function fixedValues(schema: JsonObject): unknown[] | undefined {
  if (schema.const !== undefined) {
    return [schema.const];
  }
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

function groupValues(branches: readonly unknown[]): ValueGroups {
  const groups: ValueGroups = {
    fixed: new Map(),
    plain: [],
    plainDescriptions: [],
    rest: [],
  };
  for (const branch of branches) {
    const values = valueOnly(branch) ? fixedValues(branch) : undefined;
    if (
      valueOnly(branch) &&
      values !== undefined &&
      (branch.type === undefined || typeof branch.type === "string")
    ) {
      const key = String(branch.type ?? "");
      const group = groups.fixed.get(key) ?? { descriptions: [], values: [] };
      group.values.push(...values);
      group.descriptions.push(branch.description);
      groups.fixed.set(key, group);
    } else if (valueOnly(branch) && types(branch.type).length > 0) {
      groups.plain.push(...types(branch.type));
      groups.plainDescriptions.push(branch.description);
    } else {
      groups.rest.push(branch);
    }
  }
  return groups;
}

function fixedList(
  declared: string,
  values: readonly unknown[],
  descriptions: readonly unknown[]
): JsonObject {
  return {
    ...described(mergeDescriptions(descriptions)),
    ...(values.length === 1 ? { const: values[0] } : { enum: values }),
    ...(declared === "" ? {} : { type: declared }),
  };
}

// Fixed values of one type become one list, and plain types one type, so a
// field reads as what any of its shapes could hold.
function mergeValues(branches: readonly unknown[]): unknown[] {
  const { fixed, plain, plainDescriptions, rest } = groupValues(branches);
  const plainTypes = new Set(plain);
  const lists: unknown[] = [];
  const folded: unknown[] = [];
  for (const [declared, group] of fixed) {
    const values = distinct(group.values);
    // Too many values, or a plain type that already holds them, read as
    // that type.
    if (
      declared !== "" &&
      (values.length > fixedValueLimit || plainTypes.has(declared))
    ) {
      plain.push(declared);
      folded.push(...group.descriptions);
    } else {
      lists.push(fixedList(declared, values, group.descriptions));
    }
  }
  if (plain.length === 0) {
    return [...lists, ...rest];
  }
  return [
    ...lists,
    {
      ...described(mergeDescriptions([...plainDescriptions, ...folded])),
      type: typeValue(plain),
    },
    ...rest,
  ];
}

// What one shape allows a field to hold: its own declaration, else the
// extension members it admits. A shape that only reopens a closed object
// adds nothing, so a field keeps the type its other shapes declare.
function fieldSchemas(shape: JsonObject, name: string): unknown[] {
  if (isObject(shape.properties) && Object.hasOwn(shape.properties, name)) {
    return [shape.properties[name]];
  }
  if (isObject(shape.patternProperties)) {
    return [{}];
  }
  return isObject(shape.additionalProperties)
    ? [shape.additionalProperties]
    : [];
}

class Shapes {
  readonly #sources: ReadonlyMap<string, unknown>;
  readonly #simplified = new Map<string, unknown>();
  readonly #pending = new Set<string>();
  readonly #merging = new Set<string>();

  constructor(sources: ReadonlyMap<string, unknown>) {
    this.#sources = sources;
  }

  definition(name: string): unknown {
    if (this.#simplified.has(name)) {
      return this.#simplified.get(name);
    }
    const source = this.#sources.get(name);
    if (source === undefined || this.#pending.has(name)) {
      return source;
    }
    this.#pending.add(name);
    const simplified = this.simplify(source);
    this.#pending.delete(name);
    this.#simplified.set(name, simplified);
    return simplified;
  }

  simplify(schema: unknown): unknown {
    if (!isObject(schema)) {
      return schema;
    }
    const children = mapSchema(schema, (child) => this.simplify(child));
    return isObject(children) && Array.isArray(children.anyOf)
      ? this.union(children)
      : children;
  }

  #resolve(schema: unknown): unknown {
    let current = schema;
    const followed = new Set<string>();
    for (;;) {
      const name =
        isObject(current) && Object.keys(current).length === 1
          ? definitionName(current.$ref)
          : undefined;
      if (name === undefined || followed.has(name)) {
        return current;
      }
      followed.add(name);
      current = this.definition(name) ?? current;
    }
  }

  // A union of object shapes reads as one object, the way a hand-written
  // result type does: every field any shape has, required only where every
  // shape requires it.
  union(schema: JsonObject): unknown {
    const { anyOf, description, ...rest } = schema;
    const branches = anyOf as unknown[];
    if (branches.some(acceptsAll)) {
      return withOneUnion({ ...schema, anyOf: branches });
    }
    const outer = {
      ...rest,
      ...described(
        mergeDescriptions([
          description,
          ...branches.filter(isNullSchema).map(descriptionOf),
        ])
      ),
    };
    const objects = branches.filter((branch) =>
      objectShape(this.#resolve(branch))
    );
    const others = branches
      .filter((branch) => !(isNullSchema(branch) || objects.includes(branch)))
      .map((branch) => {
        const resolved = this.#resolve(branch);
        return valueOnly(resolved) ? resolved : branch;
      });
    const merged = [
      ...(objects.length > 1
        ? [
            this.#mergeObjects(
              objects.map((branch) => this.#resolve(branch) as JsonObject)
            ),
          ]
        : objects),
      ...mergeValues(others),
    ];
    const options = branches.some(isNullSchema) ? nullable(merged) : merged;
    const [only] = options;
    return options.length === 1
      ? combine(outer, only)
      : { ...outer, anyOf: options };
  }

  #mergeObjects(shapes: readonly JsonObject[]): JsonObject {
    const names = distinct(
      shapes.flatMap((shape) =>
        Object.keys(isObject(shape.properties) ? shape.properties : {})
      )
    ) as string[];
    const required = shapes
      .map((shape) => (Array.isArray(shape.required) ? shape.required : []))
      .reduce((common, listed) =>
        common.filter((name) => listed.includes(name))
      );
    // Other keywords stay only where every shape agrees on them.
    const agreed = Object.fromEntries(
      Object.keys(shapes[0] ?? {})
        .filter(
          (key) =>
            !["description", "properties", "required"].includes(key) &&
            shapes.every(
              (shape) =>
                Object.hasOwn(shape, key) && same(shape[key], shapes[0]?.[key])
            ) &&
            // Extension members apply to the keys no pattern covers, so they
            // stay only where every shape has the same patterns.
            (key !== "additionalProperties" ||
              shapes.every((shape) =>
                same(
                  shape.patternProperties ?? null,
                  shapes[0]?.patternProperties ?? null
                )
              ))
        )
        .map((key) => [key, shapes[0]?.[key]])
    );
    return {
      ...agreed,
      ...described(mergeDescriptions(shapes.map(descriptionOf))),
      ...(names.length === 0
        ? {}
        : {
            properties: Object.fromEntries(
              names.map((name) => [
                name,
                this.#alternatives(
                  shapes.flatMap((shape) => fieldSchemas(shape, name))
                ),
              ])
            ),
          }),
      ...(required.length === 0 ? {} : { required }),
    };
  }

  #alternatives(values: readonly unknown[]): unknown {
    const options = distinct(values);
    if (options.length === 1) {
      return options[0];
    }
    // Recursive shapes stop merging where they repeat.
    const key = canonicalJson(options);
    if (this.#merging.has(key)) {
      return { anyOf: options };
    }
    this.#merging.add(key);
    const merged = this.union({ anyOf: options });
    this.#merging.delete(key);
    return merged;
  }
}

function countReferences(schema: unknown, counts: Map<string, number>): void {
  if (!isObject(schema)) {
    return;
  }
  const name = definitionName(schema.$ref);
  if (name !== undefined) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  mapSchema(schema, (child) => {
    countReferences(child, counts);
    return child;
  });
}

function referencedNames(schema: unknown): Set<string> {
  const counts = new Map<string, number>();
  countReferences(schema, counts);
  return new Set(counts.keys());
}

function reachable(
  from: unknown,
  definitions: ReadonlyMap<string, unknown>
): Set<string> {
  const found = new Set<string>();
  const queue = [...referencedNames(from)];
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (!found.has(name) && definitions.has(name)) {
      found.add(name);
      queue.push(...referencedNames(definitions.get(name)));
    }
  }
  return found;
}

function substitute(
  schema: unknown,
  inlined: ReadonlyMap<string, unknown>
): unknown {
  const converted = mapSchema(schema, (child) => substitute(child, inlined));
  const name = isObject(schema) ? definitionName(schema.$ref) : undefined;
  if (name === undefined || !inlined.has(name) || !isObject(converted)) {
    return converted;
  }
  const { $ref: _reference, ...siblings } = converted;
  return combine(siblings, substitute(inlined.get(name), inlined));
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value).length;
}

// Spelling a definition out where it is used is no longer than naming it:
// always true for one use, and for a definition no longer than its reference.
function spelledOutFits(
  name: string,
  definition: unknown,
  uses: number
): boolean {
  const named =
    uses * jsonLength({ $ref: definitionReference(name) }) +
    jsonLength({ [name]: definition });
  return uses * jsonLength(definition) <= named;
}

// A definition reads best where it is used unless naming it is shorter; the
// shared and recursive ones keep their component's name.
function spellOutDefinitions(
  body: JsonObject,
  definitions: ReadonlyMap<string, unknown>
): JsonObject {
  let root = body;
  let remaining = new Map(definitions);
  for (;;) {
    const live = reachable(root, remaining);
    remaining = new Map([...remaining].filter(([name]) => live.has(name)));
    const counts = new Map<string, number>();
    countReferences(root, counts);
    for (const definition of remaining.values()) {
      countReferences(definition, counts);
    }
    const fitting = new Set(
      [...remaining]
        .filter(
          ([name, definition]) =>
            !reachable(definition, remaining).has(name) &&
            spelledOutFits(name, definition, counts.get(name) ?? 0)
        )
        .map(([name]) => name)
    );
    // A definition is spelled out only once the ones it uses are, so each
    // is measured at the size it is copied at.
    const inlined = new Map(
      [...remaining].filter(
        ([name, definition]) =>
          fitting.has(name) &&
          ![...referencedNames(definition)].some((used) => fitting.has(used))
      )
    );
    if (inlined.size === 0) {
      break;
    }
    root = substitute(root, inlined) as JsonObject;
    remaining = new Map(
      [...remaining]
        .filter(([name]) => !inlined.has(name))
        .map(([name, definition]) => [name, substitute(definition, inlined)])
    );
  }
  return remaining.size === 0
    ? root
    : {
        ...root,
        $defs: Object.fromEntries(
          [...remaining].sort(([left], [right]) => compareUtf8(left, right))
        ),
      };
}

/**
 * Lists a tool's output the way a reader needs it: one object per result,
 * named definitions only where they are shared, and no keyword that only
 * validates. It accepts every value the full response schemas accept; the
 * runtime still checks each response against those.
 */
export function advertisedOutputSchema(
  schema: Readonly<JsonObject>
): JsonObject {
  const { $defs, ...body } = schema;
  const stripped = new Map(
    Object.entries(isObject($defs) ? $defs : {}).map(([name, definition]) => [
      name,
      strip(definition),
    ])
  );
  const anyValue = anyValueDefinitions(stripped);
  const sources = new Map(
    [...stripped]
      .filter(([name]) => !anyValue.has(name))
      .map(([name, definition]) => [
        name,
        strip(withoutReferences(definition, anyValue)),
      ])
  );
  const shapes = new Shapes(sources);
  const root = shapes.simplify(strip(withoutReferences(strip(body), anyValue)));
  if (!isObject(root)) {
    throw new Error("invalid_output_schema");
  }
  return spellOutDefinitions(
    root,
    new Map([...sources.keys()].map((name) => [name, shapes.definition(name)]))
  );
}

interface SchemaPart {
  readonly definitions: Readonly<JsonObject>;
  readonly schema: unknown;
}

function renamed(schema: unknown, names: ReadonlyMap<string, string>): unknown {
  const converted = mapSchema(schema, (child) => renamed(child, names));
  const name = isObject(schema) ? definitionName(schema.$ref) : undefined;
  const target = name === undefined ? undefined : names.get(name);
  return target === undefined || !isObject(converted)
    ? converted
    : { ...converted, $ref: definitionReference(target) };
}

function freeName(
  name: string,
  joined: ReadonlyMap<string, unknown>,
  own: Readonly<JsonObject>
): string {
  let suffix = 2;
  while (
    joined.has(`${name}_${suffix}`) ||
    Object.hasOwn(own, `${name}_${suffix}`)
  ) {
    suffix += 1;
  }
  return `${name}_${suffix}`;
}

/**
 * Joins schemas that each carry their own definitions into one definition
 * set. Schemas compiled from one document name a component the same way, so
 * a name shared with an identical definition is shared; a definition that
 * differs under a taken name is renamed in its own schema.
 */
export function joinDefinitions(parts: readonly SchemaPart[]): {
  readonly definitions: JsonObject;
  readonly schemas: readonly unknown[];
} {
  // A Map keeps any definition name, __proto__ included, an ordinary key.
  const definitions = new Map<string, unknown>();
  const schemas = parts.map(({ definitions: own, schema }) => {
    const names = new Map<string, string>();
    // A name is taken when its definition, read with this schema's renames,
    // differs from the one already joined; renaming one can take another.
    for (let changed = true; changed; ) {
      changed = false;
      for (const name of Object.keys(own)) {
        if (
          !names.has(name) &&
          definitions.has(name) &&
          !same(definitions.get(name), renamed(own[name], names))
        ) {
          names.set(name, freeName(name, definitions, own));
          changed = true;
        }
      }
    }
    for (const [name, definition] of Object.entries(own)) {
      definitions.set(names.get(name) ?? name, renamed(definition, names));
    }
    return renamed(schema, names);
  });
  return { definitions: Object.fromEntries(definitions), schemas };
}
