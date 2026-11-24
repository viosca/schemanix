import { describe, expect, it } from "vitest";
import { UnbashParser, matchGlob, parsePosixFlags } from "@schemanix/shell";

describe("@schemanix/shell", () => {
  it("parses pipelines and redirections into normalized Shell IR via unbash", () => {
    const parser = new UnbashParser();
    const statements = parser.parse('cat Molly.yaml | grep -i "herbalist" > out.txt');

    expect(statements).toHaveLength(1);
    expect(statements[0].pipelines).toHaveLength(1);
    const cmds = statements[0].pipelines[0].commands;
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).toEqual({ name: "cat", args: ["Molly.yaml"], redirects: [] });
    expect(cmds[1]).toEqual({
      name: "grep",
      args: ["-i", "herbalist"],
      redirects: [{ kind: ">", target: "out.txt", fd: undefined }]
    });
  });

  it("matches Bash glob patterns via picomatch", () => {
    expect(matchGlob("*.yaml", ["Molly.yaml", "High_Keep.yaml", "memory.txt"])).toEqual([
      "Molly.yaml",
      "High_Keep.yaml"
    ]);
  });

  it("parses clustered POSIX flags and dot-paths via aid-getopt POSIX mode", () => {
    const res = parsePosixFlags(["-la", "..", "Molly.yaml"], {
      "long|l": false,
      "all|a": false
    });
    expect(res.flags.long).toBe(true);
    expect(res.flags.all).toBe(true);
    expect(res.operands).toEqual(["..", "Molly.yaml"]);
    expect(res.errors).toEqual([]);
  });
});
