import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@schemanix/core": path.join(rootDir, "packages/core/src/index.ts"),
      "@schemanix/shell": path.join(rootDir, "packages/shell/src/index.ts"),
      "@schemanix/driver-aid": path.join(rootDir, "packages/driver-aid/src/index.ts"),
      "@schemanix/cli": path.join(rootDir, "packages/cli/src/index.ts"),
      "@schemanix/web": path.join(rootDir, "packages/web/src/index.ts")
    }
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"]
  }
});
