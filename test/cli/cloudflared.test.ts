import { describe, expect, it } from "vitest";
import { cloudflaredFile, releaseAsset } from "../../src/cli/install/cloudflared.ts";
import { cloudflaredRelease } from "./fake-machine.ts";

describe("cloudflared's release file", () => {
  it("picks the Mac .tgz or the bare Linux binary for the CPU", () => {
    expect(cloudflaredFile("macos", "arm64")).toBe("cloudflared-darwin-arm64.tgz");
    expect(cloudflaredFile("linux", "x64")).toBe("cloudflared-linux-amd64");
    expect(cloudflaredFile("linux", "ia32")).toBeNull();
  });

  it("reads the file's link and SHA-256 from GitHub's answer", () => {
    expect(
      releaseAsset(cloudflaredRelease("sha256:" + "a".repeat(64)), "cloudflared-linux-arm64"),
    ).toEqual({
      url: "https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-linux-arm64",
      sha256: "a".repeat(64),
      version: "2026.12.0",
    });
  });

  it("refuses a file with no SHA-256, a link off Cloudflare's releases, or an answer that isn't JSON", () => {
    expect(releaseAsset(cloudflaredRelease(""), "cloudflared-linux-arm64")).toBeNull();
    const moved = cloudflaredRelease().replaceAll(
      "github.com/cloudflare",
      "example.com/cloudflare",
    );
    expect(releaseAsset(moved, "cloudflared-linux-arm64")).toBeNull();
    expect(releaseAsset("<html>", "cloudflared-linux-arm64")).toBeNull();
    expect(releaseAsset(null, "cloudflared-linux-arm64")).toBeNull();
  });
});
