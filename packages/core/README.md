# @photon-ai/mcp-core

The OpenAPI-to-MCP compiler and runtime behind Photon's MCP servers: the local
[`@photon-ai/mcp`](https://www.npmjs.com/package/@photon-ai/mcp) and the hosted
server at `https://mcp.photon.codes/mcp`.

- `compiler/compile`: compiles an OpenAPI 3.1 document into a checksummed
  release, one tool per operation, keeping its schema constraints.
- `compiler/release-artifacts/index`: writes and verifies a reviewable release
  bundle, and emits the runtime module a server embeds.
- `runtime/runtime-release`: activates an embedded release after checking its
  checksum.
- `runtime/server`: builds the protocol server that serves the release's tools,
  plus any host tools (`runtime/tools`), from one tool table, and executes
  them: argument and response validation, idempotency keys (the caller's, or
  a generated one) reused on every retry and returned in the result, and
  polling of asynchronous operations with encrypted continuations. Hosts
  observe every call through `runtime/telemetry`'s events, one per call.

The host supplies the principal, the upstream origin and `fetch`, the
request-state keys and telemetry, so the core holds no credentials and makes no
assumptions about where it runs. `@modelcontextprotocol/server` is a peer
dependency.

The compile input requires `compilerPolicy.pinnedHeaders` (use `{}` for no
pins). Each pin names a header parameter that at least one compiled operation
declares, and its non-secret value must satisfy every such declaration. The
compiler keeps pinned headers out of tool input; the release sends them on
every request, including retries and polls.

The `photon-mcp-compile` command compiles and verifies bundles from the command
line:

```sh
photon-mcp-compile compile --input compile-input.json --out bundle --runtime-module runtime-release.ts
photon-mcp-compile verify-bundle --bundle bundle --expected-checksum <checksum>
```

## License

[Apache 2.0](https://github.com/photon-hq/mcp-server/blob/main/LICENSE)
