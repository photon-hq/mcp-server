import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/server/validators/cf-worker";
import { describe, expect, it } from "vitest";
import {
  advertisedOutputSchema,
  joinDefinitions,
} from "../src/compiler/output-schema.js";

type Schema = Record<string, unknown>;

const validationOnly =
  /pattern|maxLength|minLength|title|examples|failure|additionalProperties/u;

const validators = [
  new AjvJsonSchemaValidator(),
  new CfWorkerJsonSchemaValidator({ draft: "2020-12" }),
];

function accepts(schema: Schema, value: unknown): boolean[] {
  return validators.map(
    (validator) => validator.getValidator(structuredClone(schema))(value).valid
  );
}

function output(data: Schema, $defs?: Schema): Schema {
  return {
    ...($defs === undefined ? {} : { $defs }),
    anyOf: [
      {
        additionalProperties: false,
        properties: { data, status: { const: 200 } },
        required: ["status", "data"],
        type: "object",
      },
    ],
    type: "object",
  };
}

const message = {
  anyOf: [
    {
      additionalProperties: true,
      properties: {
        id: { description: "Message identifier.", type: "string" },
        platform: { const: "email" },
        subject: { type: "string" },
      },
      required: ["id", "platform", "subject"],
      type: "object",
    },
    {
      additionalProperties: true,
      properties: {
        id: { description: "Message identifier.", type: "string" },
        platform: { const: "sms" },
        segments: { type: "integer" },
      },
      required: ["id", "platform"],
      type: "object",
    },
  ],
};

describe("advertisedOutputSchema", () => {
  it("lists a union of object shapes as one object", () => {
    const original = output({ $ref: "#/$defs/Message" }, { Message: message });
    const listed = advertisedOutputSchema(original);

    expect(listed).toEqual({
      properties: {
        data: {
          properties: {
            id: { description: "Message identifier.", type: "string" },
            platform: { enum: ["email", "sms"] },
            segments: { type: "integer" },
            subject: { type: "string" },
          },
          required: ["id", "platform"],
          type: "object",
        },
        status: { const: 200 },
      },
      required: ["status", "data"],
      type: "object",
    });
    for (const data of [
      { id: "m1", platform: "email", subject: "Hi" },
      { added: true, id: "m2", platform: "sms" },
    ]) {
      expect(accepts(original, { data, status: 200 })).toEqual([true, true]);
      expect(accepts(listed, { data, status: 200 })).toEqual([true, true]);
    }
  });

  it("joins every success status into one result object", () => {
    const listed = advertisedOutputSchema({
      anyOf: [
        {
          properties: { data: { type: "string" }, status: { const: 200 } },
          required: ["status", "data"],
          type: "object",
        },
        {
          properties: { status: { const: 204 } },
          required: ["status"],
          type: "object",
        },
      ],
      type: "object",
    });

    expect(listed).toEqual({
      properties: {
        data: { type: "string" },
        status: { enum: [200, 204] },
      },
      required: ["status"],
      type: "object",
    });
  });

  it("keeps a shared definition under its component name", () => {
    const user = {
      additionalProperties: true,
      properties: {
        handle: {
          description: "The address the user sends from.",
          type: "string",
        },
        id: { description: "Photon User ID.", type: "string" },
      },
      required: ["id"],
      type: "object",
    };
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            receivedBy: { $ref: "#/$defs/UserSnapshot" },
            sentBy: { $ref: "#/$defs/UserSnapshot" },
          },
          type: "object",
        },
        { UserSnapshot: user }
      )
    );

    expect(listed.$defs).toEqual({
      UserSnapshot: {
        properties: user.properties,
        required: ["id"],
        type: "object",
      },
    });
  });

  it("spells out a definition where naming it is no shorter", () => {
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            first: { $ref: "#/$defs/MessageId" },
            second: { $ref: "#/$defs/MessageId" },
          },
          type: "object",
        },
        { MessageId: { pattern: "^msg_", type: "string" } }
      )
    );

    expect(listed.$defs).toBeUndefined();
    expect(listed.properties).toMatchObject({
      data: {
        properties: { first: { type: "string" }, second: { type: "string" } },
      },
    });
  });

  it("leaves out keywords that only validate or illustrate", () => {
    const listed = advertisedOutputSchema(
      output({
        additionalProperties: false,
        examples: [{ createdAt: "2026-01-01T00:00:00Z" }],
        properties: {
          createdAt: {
            description: "When it was created.",
            format: "date-time",
            pattern: "^\\d{4}-",
            type: "string",
          },
          failure: { not: {} },
          name: { maxLength: 64, minLength: 1, title: "Name", type: "string" },
        },
        required: ["createdAt", "failure"],
        type: "object",
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          createdAt: {
            description: "When it was created.",
            format: "date-time",
            type: "string",
          },
          name: { type: "string" },
        },
        required: ["createdAt"],
        type: "object",
      },
    });
    expect(JSON.stringify(listed)).not.toMatch(validationOnly);
  });

  it("lists more than ten fixed values by their type", () => {
    const codes = Array.from({ length: 11 }, (_, index) => `CODE_${index}`);
    const listed = advertisedOutputSchema(
      output({
        anyOf: codes.map((code) => ({
          properties: { code: { const: code, type: "string" } },
          type: "object",
        })),
      })
    );

    expect(listed.properties).toMatchObject({
      data: { properties: { code: { type: "string" } } },
    });
  });

  it("folds a null branch into the type", () => {
    const listed = advertisedOutputSchema(
      output({
        properties: {
          endedAt: {
            anyOf: [{ format: "date-time", type: "string" }, { type: "null" }],
          },
          state: { anyOf: [{ const: "done" }, { type: "null" }] },
        },
        type: "object",
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          endedAt: {
            anyOf: [{ format: "date-time", type: "string" }, { type: "null" }],
          },
          state: { enum: ["done", null] },
        },
      },
    });
  });

  it("keeps each shape's description of a field it merges", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: [
          {
            properties: {
              unitAmount: { description: "Per-unit price.", type: "string" },
            },
            type: "object",
          },
          {
            properties: {
              unitAmount: { description: "Price per package.", type: "string" },
            },
            type: "object",
          },
        ],
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          unitAmount: {
            description: "Per-unit price.\n\nPrice per package.",
            type: "string",
          },
        },
      },
    });
  });

  it("reads a recursive any-JSON-value definition as any value", () => {
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            detail: {
              additionalProperties: { $ref: "#/$defs/JsonValue" },
              type: "object",
            },
            value: {
              $ref: "#/$defs/JsonValue",
              description: "The value as sent.",
            },
          },
          type: "object",
        },
        {
          JsonValue: {
            oneOf: [
              { type: "string" },
              { type: "number" },
              { type: "boolean" },
              { type: "null" },
              { items: { $ref: "#/$defs/JsonValue" }, type: "array" },
              {
                additionalProperties: { $ref: "#/$defs/JsonValue" },
                type: "object",
              },
            ],
          },
        }
      )
    );

    expect(listed.$defs).toBeUndefined();
    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          detail: { type: "object" },
          value: { description: "The value as sent." },
        },
      },
    });
  });

  it("keeps a recursive definition named", () => {
    const listed = advertisedOutputSchema(
      output(
        { $ref: "#/$defs/Node" },
        {
          Node: {
            properties: {
              children: { items: { $ref: "#/$defs/Node" }, type: "array" },
              name: { type: "string" },
            },
            type: "object",
          },
        }
      )
    );

    expect(listed.$defs).toEqual({
      Node: {
        properties: {
          children: { items: { $ref: "#/$defs/Node" }, type: "array" },
          name: { type: "string" },
        },
        type: "object",
      },
    });
    expect(
      accepts(listed, {
        data: { children: [{ children: [], name: "leaf" }], name: "root" },
        status: 200,
      })
    ).toEqual([true, true]);
  });

  it("drops the discriminator note but keeps the rest of a description", () => {
    const listed = advertisedOutputSchema(
      output({
        description:
          'How the charge is priced.\n\nDiscriminator: {"propertyName":"model"}',
        type: "object",
      })
    );

    expect(listed.properties).toMatchObject({
      data: { description: "How the charge is priced.", type: "object" },
    });
  });

  it("leaves literal values that look like references alone", () => {
    const listed = advertisedOutputSchema(
      output(
        {
          const: { $ref: "#/$defs/Value" },
          properties: { value: { $ref: "#/$defs/Value" } },
        },
        { Value: { type: "string" } }
      )
    );

    expect(listed.properties).toMatchObject({
      data: {
        const: { $ref: "#/$defs/Value" },
        properties: { value: { type: "string" } },
      },
    });
  });
});

describe("joinDefinitions", () => {
  it("shares identical definitions and renames one that differs", () => {
    const joined = joinDefinitions([
      {
        definitions: { Value: { type: "string" } },
        schema: { $ref: "#/$defs/Value" },
      },
      {
        definitions: { Value: { type: "string" } },
        schema: { $ref: "#/$defs/Value" },
      },
      {
        definitions: {
          Box: { properties: { value: { $ref: "#/$defs/Value" } } },
          Value: { type: "number" },
        },
        schema: { $ref: "#/$defs/Box" },
      },
    ]);

    expect(joined).toEqual({
      definitions: {
        Box: { properties: { value: { $ref: "#/$defs/Value_2" } } },
        Value: { type: "string" },
        Value_2: { type: "number" },
      },
      schemas: [
        { $ref: "#/$defs/Value" },
        { $ref: "#/$defs/Value" },
        { $ref: "#/$defs/Box" },
      ],
    });
  });
});

describe("advertisedOutputSchema against the full response schemas", () => {
  const jsonValue = {
    anyOf: [
      { type: "string" },
      { type: "number" },
      { type: "boolean" },
      { type: "null" },
      { items: { $ref: "#/$defs/JsonValue" }, type: "array" },
      {
        additionalProperties: { $ref: "#/$defs/JsonValue" },
        type: "object",
      },
    ],
  };
  const problem = (properties: Schema, reopened = false) => ({
    additionalProperties: reopened ? true : { $ref: "#/$defs/JsonValue" },
    properties: { code: { type: "string" }, ...properties },
    required: ["code"],
    type: "object",
  });

  it("keeps a field any value where another shape admits extension members", () => {
    const original = output(
      {
        anyOf: [
          problem({
            reason: { description: "Why the plan is needed.", type: "string" },
          }),
          problem({}),
        ],
      },
      { JsonValue: jsonValue }
    );
    const listed = advertisedOutputSchema(original);
    const data = { code: "NEW_PROBLEM", reason: { providerCode: 123 } };

    expect(accepts(original, { data, status: 200 })).toEqual([true, true]);
    expect(accepts(listed, { data, status: 200 })).toEqual([true, true]);
    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          code: { type: "string" },
          reason: { description: "Why the plan is needed." },
        },
      },
    });
    expect(
      (listed.properties as { data: { properties: { reason: Schema } } }).data
        .properties.reason
    ).toEqual({ description: "Why the plan is needed." });
  });

  it("keeps a field's declared type where other shapes only reopen", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: [
          problem({ reason: { type: "string" } }, true),
          problem({}, true),
        ],
      })
    );

    expect(listed.properties).toMatchObject({
      data: { properties: { reason: { type: "string" } } },
    });
  });

  it("keeps every description however the shapes are ordered", () => {
    const first = { const: "a", description: "Mode A." };
    const second = { const: "b" };
    for (const anyOf of [
      [first, second],
      [second, first],
    ]) {
      const listed = advertisedOutputSchema(
        output({ properties: { mode: { anyOf } }, type: "object" })
      );
      expect(listed.properties).toMatchObject({
        data: {
          properties: {
            mode: {
              description: "Mode A.",
              enum: expect.arrayContaining(["a", "b"]),
            },
          },
        },
      });
    }
  });

  it("keeps a referenced value list's description under the field's own", () => {
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            reason: {
              anyOf: [{ $ref: "#/$defs/Reason" }, { type: "null" }],
              description: "Why purchases are refused.",
            },
          },
          type: "object",
        },
        {
          Reason: {
            description:
              'Known values: ["billing_restricted"]. Others may be added.',
            type: "string",
          },
        }
      )
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          reason: {
            description:
              'Why purchases are refused.\n\nKnown values: ["billing_restricted"]. Others may be added.',
            type: ["null", "string"],
          },
        },
      },
    });
  });

  it("keeps the description of every merged shape", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: [
          {
            description: "The payment needs authentication.",
            properties: { state: { const: "requires_action" } },
            type: "object",
          },
          {
            description: "The operation finished.",
            properties: { state: { const: "succeeded" } },
            type: "object",
          },
        ],
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        description:
          "The payment needs authentication.\n\nThe operation finished.",
      },
    });
  });
});

describe("joinDefinitions with any definition name", () => {
  it("keeps a definition named __proto__ as its own entry", () => {
    const definitions = JSON.parse(
      '{"__proto__": {"type": "string"}}'
    ) as Schema;
    const joined = joinDefinitions([
      { definitions, schema: { $ref: "#/$defs/__proto__" } },
    ]);

    expect(Object.keys(joined.definitions)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(joined.definitions)).toBe(Object.prototype);
    expect(
      advertisedOutputSchema({
        $defs: joined.definitions,
        properties: {
          first: joined.schemas[0],
          second: { $ref: "#/$defs/__proto__" },
        },
        type: "object",
      })
    ).toEqual({
      properties: { first: { type: "string" }, second: { type: "string" } },
      type: "object",
    });
  });
});

describe("advertisedOutputSchema edge shapes", () => {
  it("never spells out a chain of shared definitions into a larger schema", () => {
    const name = (level: number) => `Level${level}`.padEnd(128, "x");
    const definitions: Schema = { [name(10)]: { type: "string" } };
    for (let level = 0; level < 10; level += 1) {
      const next = { $ref: `#/$defs/${name(level + 1)}` };
      definitions[name(level)] = {
        properties: { left: next, right: next },
        type: "object",
      };
    }
    const original = output({ $ref: `#/$defs/${name(0)}` }, definitions);
    const listed = advertisedOutputSchema(original);

    expect(JSON.stringify(listed).length).toBeLessThanOrEqual(
      JSON.stringify(original).length
    );
  });

  it("keeps a documented alternative beside one that accepts every value", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: [
          {},
          {
            properties: { id: { description: "Message ID", type: "string" } },
            type: "object",
          },
        ],
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        anyOf: [
          {},
          {
            properties: { id: { description: "Message ID", type: "string" } },
          },
        ],
      },
    });
  });

  it("drops extension members whose pattern coverage differs between shapes", () => {
    const shape = (pattern: string) => ({
      additionalProperties: { type: "integer" },
      patternProperties: { [pattern]: { type: "string" } },
      type: "object",
    });
    const original = output({ anyOf: [shape("^a"), shape("^b")] });
    const listed = advertisedOutputSchema(original);
    const data = { alpha: "ok" };

    expect(accepts(original, { data, status: 200 })).toEqual([true, true]);
    expect(accepts(listed, { data, status: 200 })).toEqual([true, true]);
  });

  it("keeps a producer description that starts like the discriminator note", () => {
    const listed = advertisedOutputSchema(
      output({
        description: "Discriminator: the field that names the variant.",
        type: "object",
      })
    );

    expect(listed.properties).toMatchObject({
      data: { description: "Discriminator: the field that names the variant." },
    });
  });

  it("keeps the descriptions of allOf parts and array items", () => {
    const listed = advertisedOutputSchema(
      output({
        allOf: [{ description: "Sorted newest first." }],
        items: { description: "One delivery attempt." },
        type: "array",
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        description: "Sorted newest first.",
        items: { description: "One delivery attempt." },
        type: "array",
      },
    });
  });
});

describe("advertisedOutputSchema merging rules", () => {
  const jsonValue = {
    anyOf: [
      { type: "string" },
      { type: "number" },
      { type: "boolean" },
      { type: "null" },
      { items: { $ref: "#/$defs/JsonValue" }, type: "array" },
      {
        additionalProperties: { $ref: "#/$defs/JsonValue" },
        type: "object",
      },
    ],
    description: "Any JSON value.",
  };

  it("never lends a forbidden field a shape's extension members", () => {
    const sticker = {
      properties: {
        placement: { description: "Where the sticker sits.", type: "string" },
      },
      type: "object",
    };
    const listed = advertisedOutputSchema(
      output(
        {
          anyOf: [
            {
              additionalProperties: {
                additionalProperties: { $ref: "#/$defs/JsonValue" },
                type: "object",
              },
              properties: { imessage: { not: {} } },
              type: "object",
            },
            {
              properties: {
                imessage: { properties: { sticker }, type: "object" },
              },
              type: "object",
            },
          ],
        },
        { JsonValue: jsonValue }
      )
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          imessage: { properties: { sticker }, type: "object" },
        },
      },
    });
  });

  it("merges a nullable fixed value with the other shapes' values", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: [
          {
            properties: {
              state: {
                anyOf: [
                  { const: "succeeded", type: "string" },
                  { type: "null" },
                ],
              },
            },
            type: "object",
          },
          {
            properties: { state: { const: "failed", type: "string" } },
            type: "object",
          },
        ],
      })
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          state: {
            enum: ["succeeded", "failed", null],
            type: ["null", "string"],
          },
        },
      },
    });
  });

  it("lists more than ten untyped fixed values by their type", () => {
    const listed = advertisedOutputSchema(
      output({
        anyOf: Array.from({ length: 11 }, (_, index) => ({
          properties: { code: { const: `CODE_${index}` } },
          type: "object",
        })),
      })
    );

    expect(listed.properties).toMatchObject({
      data: { properties: { code: { type: "string" } } },
    });
  });

  it("flattens nested unions and keeps structure beside an open alternative", () => {
    const retirement = {
      properties: { reason: { type: "string" } },
      type: "object",
    };
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            nested: {
              anyOf: [
                { $ref: "#/$defs/Retirement" },
                { anyOf: [{ $ref: "#/$defs/Retirement" }, { type: "null" }] },
              ],
            },
            open: {
              anyOf: [
                {},
                {
                  anyOf: [
                    {},
                    {
                      properties: { a: { type: "string" } },
                      type: "object",
                    },
                  ],
                },
                { properties: { b: { type: "number" } }, type: "object" },
                {
                  items: { $ref: "#/$defs/Retirement" },
                  type: "array",
                },
              ],
            },
          },
          type: "object",
        },
        { Retirement: retirement }
      )
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          nested: { anyOf: [retirement, { type: "null" }] },
          open: {
            anyOf: [
              {},
              {
                properties: { a: { type: "string" }, b: { type: "number" } },
                type: "object",
              },
              { items: retirement, type: "array" },
            ],
          },
        },
      },
    });
  });

  it("keeps an any-value definition's description where it is used", () => {
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            error: {
              anyOf: [
                {
                  additionalProperties: { $ref: "#/$defs/JsonValue" },
                  properties: { code: { type: "string" } },
                  type: "object",
                },
                {
                  additionalProperties: { $ref: "#/$defs/JsonValue" },
                  properties: {
                    code: { type: "string" },
                    reason: { description: "Why it failed.", type: "string" },
                  },
                  type: "object",
                },
              ],
            },
            payload: { $ref: "#/$defs/JsonValue" },
          },
          type: "object",
        },
        { JsonValue: jsonValue }
      )
    );

    expect(listed.properties).toMatchObject({
      data: {
        properties: {
          error: {
            properties: { reason: { description: "Why it failed." } },
          },
          payload: { description: "Any JSON value." },
        },
      },
    });
    expect(listed.properties).not.toMatchObject({
      data: {
        properties: {
          error: {
            properties: { reason: { type: expect.anything() } },
          },
        },
      },
    });
  });
});

describe("advertisedOutputSchema documented alternatives", () => {
  it("keeps the fields of a definition that also accepts any value", () => {
    const details = {
      properties: { id: { description: "Message ID", type: "string" } },
      type: "object",
    };
    const listed = advertisedOutputSchema(
      output(
        {
          properties: {
            first: { $ref: "#/$defs/Details" },
            second: { $ref: "#/$defs/Details" },
          },
          type: "object",
        },
        { Details: { anyOf: [{}, details] } }
      )
    );

    expect(JSON.stringify(listed)).toContain('"description":"Message ID"');
    expect(
      accepts(listed, {
        data: { first: 1, second: { id: "m1" } },
        status: 200,
      })
    ).toEqual([true, true]);
  });

  it("keeps the description of a branch that only allows null", () => {
    for (const empty of [
      { description: "No result.", enum: [null] },
      { description: "No result.", type: ["null"] },
    ]) {
      const listed = advertisedOutputSchema(
        output({
          properties: { result: { anyOf: [{ type: "string" }, empty] } },
          type: "object",
        })
      );
      expect(listed.properties).toMatchObject({
        data: {
          properties: {
            result: { description: "No result.", type: ["null", "string"] },
          },
        },
      });
    }
  });
});
