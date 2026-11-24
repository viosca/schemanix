import { describe, expect, it } from "vitest";
import { VFSError } from "@schemanix/core";

describe("@schemanix/core", () => {
  it("constructs standardized POSIX VFS errors", () => {
    const enoent = VFSError.enoent("/adventures/missing");
    expect(enoent).toBeInstanceOf(VFSError);
    expect(enoent.code).toBe("ENOENT");
    expect(enoent.path).toBe("/adventures/missing");
    expect(enoent.message).toContain("ENOENT");

    const erofs = VFSError.erofs("/articles/Physics.md");
    expect(erofs.code).toBe("EROFS");

    const enotsup = VFSError.enotsup("mkdir", "/issues/142");
    expect(enotsup.code).toBe("ENOTSUP");
    expect(enotsup.message).toContain("mkdir");
  });
});
