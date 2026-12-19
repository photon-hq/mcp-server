import { readFileSync } from "node:fs";
import { compileRelease } from "@photon-ai/mcp-core/compiler/compile";
import { describe, expect, it } from "vitest";
import { restrictToOauthScopes } from "../src/admission.js";

const operation = (permissions?: readonly string[]) => ({
  operationId: "op",
  ...(permissions === undefined
    ? {}
    : { "x-required-permissions": permissions }),
});

describe("restrictToOauthScopes", () => {
  it("keeps operations whose every permission is an OAuth scope", () => {
    const { aggregate, excluded } = restrictToOauthScopes(
      {
        openapi: "3.1.0",
        paths: {
          "/v1/projects/{id}": {
            get: operation(["project:read"]),
            parameters: [],
            patch: operation(["project:read", "project:write"]),
          },
        },
      },
      ["project:read", "project:write"]
    );
    expect(excluded).toEqual([]);
    expect(aggregate.paths).toEqual({
      "/v1/projects/{id}": {
        get: operation(["project:read"]),
        parameters: [],
        patch: operation(["project:read", "project:write"]),
      },
    });
  });

  it("reads permissions stated only in security", () => {
    const secured = (scope: string) => ({
      operationId: "op",
      security: [{ accountServiceKey: [] }, { oauth2: [scope] }],
    });
    const { excluded } = restrictToOauthScopes(
      {
        paths: {
          "/v1/organizations/{organizationId}/ten-dlc/brands": {
            get: secured("ten_dlc:read"),
            post: secured("ten_dlc:write"),
          },
        },
      },
      ["ten_dlc:read"]
    );
    expect(excluded).toEqual([
      "POST /v1/organizations/{organizationId}/ten-dlc/brands",
    ]);
  });

  it("disables first-party, unlisted and unannotated operations", () => {
    const { aggregate, excluded } = restrictToOauthScopes(
      {
        paths: {
          "/v1/account": { delete: operation(["security:write"]) },
          "/v1/account/security/mfa": { get: operation() },
          "/v1/projects/{id}/api-keys": {
            post: operation(["project:read", "project:manage_api_keys"]),
          },
          "/v1/status": { get: operation([]) },
        },
      },
      ["project:read"]
    );
    expect(excluded).toEqual([
      "DELETE /v1/account",
      "GET /v1/account/security/mfa",
      "POST /v1/projects/{id}/api-keys",
      "GET /v1/status",
    ]);
    expect(aggregate.paths).toMatchObject({
      "/v1/account": { delete: { "x-photon-mcp": { enabled: false } } },
      "/v1/projects/{id}/api-keys": {
        post: {
          "x-required-permissions": ["project:read", "project:manage_api_keys"],
        },
      },
    });
  });

  it("disables secret operations even within OAuth scopes", () => {
    const path =
      "/v1/projects/{projectId}/webhooks/destinations/{destinationId}/secret-rotations";
    const { excluded } = restrictToOauthScopes(
      {
        paths: {
          [path]: {
            post: {
              ...operation(["project:write"]),
              operationId: "rotateWebhookSigningSecret",
            },
          },
        },
      },
      ["project:write"]
    );
    expect(excluded).toEqual([`POST ${path}`]);
  });

  it("overrides producer MCP options when excluding", () => {
    const { aggregate } = restrictToOauthScopes(
      {
        paths: {
          "/v1/account": {
            delete: {
              ...operation(["security:write"]),
              "x-photon-mcp": { enabled: true },
            },
          },
        },
      },
      []
    );
    expect(aggregate.paths).toEqual({
      "/v1/account": {
        delete: {
          ...operation(["security:write"]),
          "x-photon-mcp": { enabled: false },
        },
      },
    });
  });

  it("fails the catalog refresh on a behavior mark in x-photon-mcp of an operation it excludes", () => {
    const catalog = (file: string) =>
      JSON.parse(
        readFileSync(new URL(`../catalog/${file}`, import.meta.url), "utf8")
      );
    const aggregate = catalog("openapi.json");
    const rotate = Object.values(
      aggregate.paths as Record<string, Record<string, Record<string, unknown>>>
    )
      .flatMap((item) => Object.values(item))
      .find(
        (candidate) => candidate.operationId === "rotateWebhookSigningSecret"
      ) as Record<string, unknown>;
    rotate["x-photon-mcp"] = { destructive: true, enabled: false };

    expect(() =>
      compileRelease({
        aggregate: restrictToOauthScopes(
          aggregate,
          catalog("oauth-scopes.json")
        ).aggregate,
        aggregateEtag: '"catalog"',
        compilerPolicy: { operationPollLimit: 3, pinnedHeaders: {} },
        environment: "production",
      })
    ).toThrowError(
      'invalid_mcp_extension: x-photon-mcp on rotateWebhookSigningSecret has "destructive"; behavior marks belong in x-photon-behavior'
    );
  });

  it("disables operations whose security refuses an API key", () => {
    const { excluded } = restrictToOauthScopes(
      {
        paths: {
          "/v1/organizations/{organizationId}/members": {
            get: {
              ...operation(["organization:read"]),
              security: [
                { accountServiceKey: [] },
                { oauth2: ["organization:read"] },
              ],
            },
          },
          "/v1/organizations/current": {
            get: {
              ...operation(["organization:read"]),
              operationId: "getCurrentOrganization",
              security: [
                { serviceIdentityBearer: [] },
                { oauth2: ["organization:read"] },
              ],
            },
          },
        },
      },
      ["organization:read"]
    );
    expect(excluded).toEqual(["GET /v1/organizations/current"]);
  });

  it("disables operations that need another scheme alongside an API key", () => {
    const { excluded } = restrictToOauthScopes(
      {
        paths: {
          "/v1/machines": {
            get: {
              ...operation(["organization:read"]),
              security: [{ accountServiceKey: [], serviceIdentityBearer: [] }],
            },
          },
        },
      },
      ["organization:read"]
    );
    expect(excluded).toEqual(["GET /v1/machines"]);
  });

  it("enables account-key operations outside OAuth scopes", () => {
    const listOrganizations = {
      ...operation(["account:read_organizations"]),
      operationId: "listOrganizations",
      security: [{ accountServiceKey: [] }],
      "x-photon-mcp": { enabled: false },
    };
    const { aggregate, excluded } = restrictToOauthScopes(
      { paths: { "/v1/organizations": { get: listOrganizations } } },
      ["organization:read"]
    );
    expect(excluded).toEqual([]);
    expect(aggregate.paths).toEqual({
      "/v1/organizations": {
        get: { ...listOrganizations, "x-photon-mcp": { enabled: true } },
      },
    });
  });
});
