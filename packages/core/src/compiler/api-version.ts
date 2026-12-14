export function checkApiVersion(
  pin: string,
  aggregate: {
    readonly info: { readonly version: string };
    readonly "x-photon-versions": readonly {
      readonly lifecycle: string;
      readonly version: string;
    }[];
  }
): void {
  const catalog = aggregate["x-photon-versions"];
  const newest =
    catalog?.find((entry) => entry.lifecycle === "latest") ??
    catalog
      ?.filter((entry) => entry.lifecycle === "preview")
      .sort((a, b) => b.version.localeCompare(a.version))[0];
  if (!newest?.version) {
    throw new Error("No latest or preview API date in x-photon-versions.");
  }
  if (pin !== newest.version) {
    throw new Error(
      `Photon-Version ${pin} is stale; expected ${newest.version}.`
    );
  }
  if (aggregate.info.version !== pin) {
    throw new Error(
      `OpenAPI date ${aggregate.info.version} does not match Photon-Version ${pin}.`
    );
  }
}
