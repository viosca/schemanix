import { describe, expect, it } from "vitest";
import { CLI_VERSION, runCliArgs } from "@schemanix/cli";

describe("@schemanix/cli", () => {
  it("handles --version and --help flags via POSIX getopt", () => {
    const vRes = runCliArgs(["--version"]);
    expect(vRes.exitCode).toBe(0);
    expect(vRes.output).toBe(`schemanix v${CLI_VERSION}`);

    const hRes = runCliArgs(["-h"]);
    expect(hRes.exitCode).toBe(0);
    expect(hRes.output).toContain("Usage: snx");
  });
});
