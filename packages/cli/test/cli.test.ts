import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import { ShellSession } from "@schemanix/shell";
import { CLI_VERSION, runCli } from "@schemanix/cli";

function createMockSession(): ShellSession {
  const transport: GraphQLTransport = {
    async request<T>(operationName: string): Promise<T> {
      if (operationName === "UserContextGetUser") {
        return { user: { id: "u1", username: "viosca" } } as T;
      }
      if (operationName === "SearchMyContent") {
        return { search: { items: [] } } as T;
      }
      throw new Error(`Unexpected op: ${operationName}`);
    }
  };
  const vfs = new SchemanixVFS();
  vfs.mount("/", new AidDriver({ transport }));
  return new ShellSession({ vfs, color: false });
}

describe("@schemanix/cli", () => {
  it("handles --version, --help, and unknown flag errors", async () => {
    const out: string[] = [];
    const err: string[] = [];

    const vRes = await runCli(["--version"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(vRes.exitCode).toBe(0);
    expect(vRes.stdout.trim()).toBe(`schemanix v${CLI_VERSION}`);

    const hRes = await runCli(["-h"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(hRes.exitCode).toBe(0);
    expect(hRes.stdout).toContain("Usage: snx");

    const badRes = await runCli(["--unknown-flag"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(badRes.exitCode).toBe(2);
    expect(badRes.stderr).toContain("Unknown option: --unknown-flag");
  });

  it("executes one-shot commands via -c against an injected ShellSession", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const session = createMockSession();

    const res = await runCli(["-c", "pwd && ls /"], {
      session,
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("/\n");
    expect(res.stdout).toContain("adventures");
    expect(res.stdout).toContain("scenarios");
    expect(res.stdout).toContain("user");
    expect(err).toEqual([]);
  });
});
