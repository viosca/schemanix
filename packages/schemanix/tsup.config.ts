import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/mcp.ts", "src/bin.ts", "src/mcp-bin.ts"],
  format: ["esm"],
  dts: {
    entry: ["src/index.ts", "src/mcp.ts"],
    compilerOptions: {
      composite: false,
      incremental: false
    }
  },
  clean: true
});
