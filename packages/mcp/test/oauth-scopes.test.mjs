import { describe, expect, it } from "vitest";
import { grantableScopeNames } from "../scripts/oauth-scopes.mjs";

describe("grantableScopeNames", () => {
  it("writes sorted, unique names from scope descriptors", () => {
    const read = { description: "View account profile.", name: "account:read" };
    const write = {
      description: "Edit account profile.",
      name: "account:write",
    };
    expect(grantableScopeNames({ scopes: [write, read, write] })).toEqual([
      "account:read",
      "account:write",
    ]);
  });

  it("accepts the previous string-list response", () => {
    expect(grantableScopeNames({ scopes: ["account:read"] })).toEqual([
      "account:read",
    ]);
  });

  it("rejects a missing list or any entry without a valid name", () => {
    expect(() => grantableScopeNames({})).toThrow("returned no scope list");
    for (const scope of [null, {}, { name: 1 }, { name: "" }, { name: " " }]) {
      expect(() =>
        grantableScopeNames({ scopes: ["account:read", scope] })
      ).toThrow("invalid scope name");
    }
  });
});
