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
