import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { revertsAgentAvatar } from "../scripts/agent-profile-avatar.mjs";

const current = JSON.parse(
  await readFile(new URL("../catalog/openapi.json", import.meta.url), "utf8")
);
const path = "/v1/projects/{projectId}/agent-profile/avatar";

function oldWrite(operationId) {
  return {
    operationId,
    responses: {
      200: {
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/AgentProfile" },
          },
        },
      },
    },
  };
}

it("defers only the pre-cut avatar catalog during daily refresh", () => {
  const previous = {
    delete: oldWrite("resetAgentProfileAvatar"),
    put: oldWrite("commitAgentProfileAvatar"),
  };
  const old = { paths: { [path]: previous } };
  expect(revertsAgentAvatar(current, old)).toBe(true);
  expect(revertsAgentAvatar(old, old)).toBe(false);
  expect(revertsAgentAvatar(current, current)).toBe(false);
  expect(revertsAgentAvatar(current, { paths: {} })).toBe(false);
  expect(
    revertsAgentAvatar(current, {
      paths: { [path]: { ...previous, put: oldWrite("unrelated") } },
    })
  ).toBe(false);
});
