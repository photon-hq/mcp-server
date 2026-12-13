import { expect, it } from "vitest";
import { checkApiVersion } from "../src/compiler/api-version.js";

const latest = { lifecycle: "latest", version: "2026-07-01" };
const preview = { lifecycle: "preview", version: "2026-08-01" };

it("requires latest even when a later preview exists", () => {
  const aggregate = {
    info: { version: latest.version },
    "x-photon-versions": [latest, preview],
  };
  checkApiVersion(latest.version, aggregate);
  expect(() => checkApiVersion(preview.version, aggregate)).toThrow(
    "expected 2026-07-01"
  );
});

it("rejects a stale pin even when the schema still matches it", () => {
  const older = { lifecycle: "preview", version: "2026-06-01" };
  const catalog = [older, preview];
  checkApiVersion(preview.version, {
    info: { version: preview.version },
    "x-photon-versions": catalog,
  });
  expect(() =>
    checkApiVersion(older.version, {
      info: { version: older.version },
      "x-photon-versions": catalog,
    })
  ).toThrow("expected 2026-08-01");
});

it("selects the newest preview by date even when previews are out of order", () => {
  expect(() =>
    checkApiVersion(preview.version, {
      info: { version: preview.version },
      "x-photon-versions": [
        { lifecycle: "preview", version: "2026-06-01" },
        preview,
        { lifecycle: "preview", version: "2026-07-01" },
      ],
    })
  ).not.toThrow();
});

it("does not compile an older schema under the newest pin", () => {
  expect(() =>
    checkApiVersion(latest.version, {
      info: { version: "2026-06-01" },
      "x-photon-versions": [latest],
    })
  ).toThrow("OpenAPI date");
});
