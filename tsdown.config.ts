import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "./src/index.ts",
    assets: "./src/assets.ts",
    server: "./src/server.ts",
  },
  format: ["esm", "cjs"],
  outDir: "./dist",
  clean: true,
  dts: true,
  sourcemap: true,
  target: "es2020",
  platform: "neutral",
  define: {
    __RELAY_SDK__: "true",
  },
});
