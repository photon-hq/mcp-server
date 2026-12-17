# Contributing

## Development

Requires Node.js 22 or newer and pnpm 11.

```sh
pnpm install
pnpm verify
pnpm --filter @photon-ai/mcp smoke
```

The local catalog is compiled from a committed copy of the production API
contract: `packages/mcp/catalog/openapi.json` and the OAuth-grantable scopes in
`packages/mcp/catalog/oauth-scopes.json`. Building `@photon-ai/mcp` compiles
them into `packages/mcp/src/generated/runtime-release.ts` and writes a
reviewable bundle to `packages/mcp/.release/production/`, including
`tools.txt` and the operations it excluded. The same catalog always produces
the same release.

The release build checks `packages/mcp/catalog/api-version.json` against
the public API versions catalog in OpenAPI's `x-photon-versions` and the
schema's `info.version`. Use `latest`, or the newest `preview` if there is
no `latest`. CI and release also run `refresh-catalog --check-version` against
the live catalog without writing files, so a stale snapshot cannot hide an
old pin. When the date changes, update the pin and refresh the catalog together.

Update the catalog from `https://api.photon.codes`:

```sh
pnpm --filter @photon-ai/mcp-core build
pnpm --filter @photon-ai/mcp refresh-catalog
pnpm build
```

A daily workflow does this and opens a pull request with the tool changes and
a patch version bump. Once the pull request's checks pass, the workflow merges
it and publishes the version with an `mcp-v<version>` release; a failing check
leaves the pull request open.

During the agent avatar rollout, the refresh defers both catalog files if
production still lacks the avatar read and both avatar writes still return
`AgentProfile`. This also defers unrelated daily changes. Refresh resumes
when production publishes the new contract. Ship the updated client before
the API drops the name fields: the new tools accept either response and
return only `avatarUrl`, but the old tools require the names. The new
`getAgentProfileAvatar` tool needs the API read to be live before use.

Run the built server:

```sh
PHOTON_API_KEY=pho_ask_... node packages/mcp/dist/cli.js
```

## Releasing

Each package is versioned and released on its own. Bump `version` in the
package's `package.json` (and `packages/mcp/server.json` when releasing
`@photon-ai/mcp`) through a pull request, then publish a GitHub
release on `main` tagged with the package and version:

| Package | Tag |
| --- | --- |
| `@photon-ai/mcp-core` | `mcp-core-v<version>` |
| `@photon-ai/mcp` | `mcp-v<version>` |

The release workflow verifies the tag against `package.json`, runs
`pnpm verify`, packs and attests the tarball, installs it and lists its tools,
then publishes it from the `npm` environment with trusted publishing and
provenance. For `@photon-ai/mcp`, the workflow also publishes
`packages/mcp/server.json` (`io.github.photon-hq/mcp`) to the Official MCP
Registry via GitHub OIDC once the npm package is live. Release
`@photon-ai/mcp-core` before an `@photon-ai/mcp` version that needs it; the
workflow refuses an `@photon-ai/mcp` release whose core version is not on npm.

## How tools are built

Each tool is one Photon HTTP operation. The compiler reads the OpenAPI
document, keeps the operations producers have not excluded with
`x-photon-mcp: { enabled: false }`, and emits a checksummed release. At
runtime the server validates arguments against the compiled schema, calls the
operation, validates the response, and polls asynchronous Operations within a
30-second budget. Mutations that declare an idempotency header get a generated
key and are retried only with that key.

A tool's annotations come from the operation's `x-photon-behavior` marks:
`readOnly`, `destructive`, `idempotent` and `openWorld` become
`readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`.
A missing mark takes MCP's cautious default (not read-only, destructive, not
idempotent, open-world), except that a `GET` or `HEAD`, the methods RFC 9110
defines as safe, stays read-only and idempotent, and a missing `destructive`
is the opposite of the tool's read-only hint. A key in `x-photon-behavior`
that the compiler doesn't know is ignored, and a known mark must be a boolean.
`x-photon-mcp` takes only `enabled`: any other key there fails the compile
with an error that names the operation and the key, and a behavior mark's
error says it belongs in `x-photon-behavior`.

Arguments are checked strictly; responses are read openly. A response may
carry properties and enum values the release does not know, because producers
add them without changing the API version and a published catalog cannot be
recompiled for every API deployment. Missing required properties, changed
types and different `const` values are still rejected.
