import { describe, expect, it } from "vitest";
import { bumpOf, compareVersions, parseVersion } from "../src/core/versions.ts";

describe("versions", () => {
  it("reads semver-ish versions, with or without a v prefix", () => {
    expect(parseVersion("1.2.3")).toEqual({ nums: [1, 2, 3], pre: "" });
    expect(parseVersion("v6.4.1")).toEqual({ nums: [6, 4, 1], pre: "" });
    expect(parseVersion("2.1")).toEqual({ nums: [2, 1, 0], pre: "" });
    expect(parseVersion("1.2.3.4")).toEqual({ nums: [1, 2, 3, 4], pre: "" });
    expect(parseVersion("1.0.0-beta.2+build.5")).toEqual({ nums: [1, 0, 0], pre: "beta.2" });
    expect(parseVersion("dev-main")).toBeNull();
    expect(parseVersion("3.x-dev")).toBeNull();
    expect(parseVersion("9cc6668eac8b")).toBeNull();
  });

  it("orders versions, pre-releases before the release", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
    expect(compareVersions("dev-main", "1.0.0")).toBeNull();
  });

  it("names the kind of change from the first number that differs", () => {
    expect(bumpOf("4.5.0", "4.6.0")).toEqual({ bump: "minor", down: false });
    expect(bumpOf("3.12.1", "3.13.0")).toEqual({ bump: "minor", down: false });
    expect(bumpOf("v7.3.1", "v7.3.4")).toEqual({ bump: "patch", down: false });
    expect(bumpOf("1.9.0", "2.0.0")).toEqual({ bump: "major", down: false });
    expect(bumpOf("1.2.3.4", "1.2.3.5")).toEqual({ bump: "patch", down: false });
    expect(bumpOf("1.2.3", "1.2.3.1")).toEqual({ bump: "patch", down: false });
  });

  it("flags downgrades and leaves what it cannot rank as other", () => {
    expect(bumpOf("2.1.0", "2.0.5")).toEqual({ bump: "minor", down: true });
    expect(bumpOf("2.0.0-rc.1", "2.0.0")).toEqual({ bump: "other", down: false });
    expect(bumpOf("dev-main", "1.0.0")).toEqual({ bump: "other", down: false });
    expect(bumpOf("1.0.0", "1.0.0")).toEqual({ bump: "other", down: false });
  });
});
