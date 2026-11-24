import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "iife"],
  globalName: "SchemanixWeb",
  dts: {
    compilerOptions: {
      composite: false,
      incremental: false
    }
  },
  clean: true
});
