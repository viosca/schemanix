import { fileURLToPath } from "node:url";
import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: "@schemanix/core", replacement: path.join(rootDir, "packages/core/src/index.ts") },
      { find: "@schemanix/shell", replacement: path.join(rootDir, "packages/shell/src/index.ts") },
      {
        find: "@schemanix/driver-aid",
        replacement: path.join(rootDir, "drivers/aid/src/index.ts")
      },
      {
        find: "@schemanix/driver-mediawiki",
        replacement: path.join(rootDir, "drivers/mediawiki/src/index.ts")
      },
      { find: "@schemanix/cli", replacement: path.join(rootDir, "packages/cli/src/index.ts") },
      { find: "@schemanix/mcp", replacement: path.join(rootDir, "packages/mcp/src/index.ts") },
      {
        find: "@schemanix/web/aid",
        replacement: path.join(rootDir, "packages/web/src/aid-bridge.ts")
      },
      {
        find: "@schemanix/web/mediawiki",
        replacement: path.join(rootDir, "packages/web/src/mediawiki-bridge.ts")
      },
      { find: "@schemanix/web", replacement: path.join(rootDir, "packages/web/src/index.ts") }
    ]
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "drivers/*/test/**/*.test.ts"]
  }
});
