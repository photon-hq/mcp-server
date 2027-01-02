import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CompiledRelease } from "../src/compiler/compile.js";
import { writeRuntimeModule } from "../src/compiler/release-artifacts/index.js";

export interface RuntimePayload {
  readonly privateCapabilities: readonly { readonly operationId: string }[];
  readonly schemas: Record<
    string,
    {
      readonly input: Record<string, unknown>;
      readonly output: Record<string, unknown>;
    }
  >;
  readonly tools: readonly { readonly name: string }[];
}

// The runtime module a server embeds, written and imported as a host would.
export async function emitRuntimeRelease(release: CompiledRelease) {
  const root = await mkdtemp(join(tmpdir(), "runtime-release-"));
  const file = join(root, "runtime-release.ts");
  try {
    const identity = await writeRuntimeModule(release, file);
    const emitted = (await import(
      `${pathToFileURL(file).href}?checksum=${identity.checksum}`
    )) as {
      readonly default: RuntimePayload;
      readonly runtimeReleaseChecksum: string;
    };
    const checksum = emitted.runtimeReleaseChecksum;
    return {
      checksum,
      identity,
      payload: emitted.default,
    };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
