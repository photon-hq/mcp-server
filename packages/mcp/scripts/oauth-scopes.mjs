export function grantableScopeNames(response) {
  if (!Array.isArray(response?.scopes)) {
    throw new Error("GET /v1/auth/oauth/scopes returned no scope list.");
  }

  const names = response.scopes.map((scope) => {
    const name = typeof scope === "string" ? scope : scope?.name;
    if (typeof name !== "string" || !name || name.trim() !== name) {
      throw new Error(
        "GET /v1/auth/oauth/scopes returned an invalid scope name."
      );
    }
    return name;
  });
  return [...new Set(names)].sort();
}
