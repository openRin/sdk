import { describe, expect, test } from "bun:test";
import type { BuildInfoDTO } from "@openrin/contracts/lite";
import { formatPublicAppVersion } from "../lib/render-context.ts";

function makeBuildInfo(overrides: Partial<BuildInfoDTO>): BuildInfoDTO {
  return {
    sdkVersion: "1.0.0",
    appVersion: "1.0.0",
    releasePackage: "@openrin/preset-blog",
    ...overrides,
  };
}

describe("formatPublicAppVersion", () => {
  test("appends short commit sha to dev prerelease version", () => {
    expect(
      formatPublicAppVersion(
        makeBuildInfo({
          appVersion: "1.2.0-dev",
          commitSha: "57CA06CBED1A6AB206DDFFC8C83B46FEC778DCEA",
        }),
      ),
    ).toBe("1.2.0-dev+57ca06c");
  });

  test("appends short commit sha when releaseChannel is dev", () => {
    expect(
      formatPublicAppVersion(
        makeBuildInfo({
          appVersion: "1.2.0",
          releaseChannel: "dev",
          commitSha: "57ca06c",
        }),
      ),
    ).toBe("1.2.0+57ca06c");
  });

  test("keeps stable, alpha, and nightly versions unchanged even with commitSha", () => {
    expect(
      formatPublicAppVersion(makeBuildInfo({ appVersion: "1.0.1", commitSha: "57ca06c" })),
    ).toBe("1.0.1");
    expect(
      formatPublicAppVersion(
        makeBuildInfo({
          appVersion: "1.1.0-alpha.1",
          releaseChannel: "alpha",
          commitSha: "57ca06c",
        }),
      ),
    ).toBe("1.1.0-alpha.1");
    expect(
      formatPublicAppVersion(
        makeBuildInfo({
          appVersion: "1.1.0-nightly.20261219",
          releaseChannel: "nightly",
          commitSha: "57ca06c",
        }),
      ),
    ).toBe("1.1.0-nightly.20261219");
  });

  test("keeps dev version unchanged without commitSha or with invalid commitSha", () => {
    expect(formatPublicAppVersion(makeBuildInfo({ appVersion: "1.2.0-dev" }))).toBe("1.2.0-dev");
    expect(
      formatPublicAppVersion(makeBuildInfo({ appVersion: "1.2.0-dev", commitSha: "not-a-sha" })),
    ).toBe("1.2.0-dev");
    expect(
      formatPublicAppVersion(makeBuildInfo({ appVersion: "1.2.0-dev", commitSha: "123456" })),
    ).toBe("1.2.0-dev");
  });

  test("is idempotent when short commit sha is already included", () => {
    expect(
      formatPublicAppVersion(
        makeBuildInfo({ appVersion: "1.2.0-dev+57ca06c", commitSha: "57ca06cdef" }),
      ),
    ).toBe("1.2.0-dev+57ca06c");
    expect(
      formatPublicAppVersion(
        makeBuildInfo({ appVersion: "1.2.0-dev.57ca06c", commitSha: "57CA06C" }),
      ),
    ).toBe("1.2.0-dev.57ca06c");
  });

  test("returns undefined for empty buildInfo", () => {
    expect(formatPublicAppVersion(undefined)).toBeUndefined();
    expect(
      formatPublicAppVersion(makeBuildInfo({ appVersion: "   ", sdkVersion: "1.2.0-dev" })),
    ).toBeUndefined();
  });
});
