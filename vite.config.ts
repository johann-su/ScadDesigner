import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// In development the native OpenSCAD on this machine (if any) is offered to the app under /api as a second engine next to WebAssembly — see src/node/render-server.ts. A production build is static and has only the WebAssembly engine, unless VITE_RENDER_URL points it at a render service.
function nativeRenderService(): Plugin {
  return {
    name: "scad-designer-native-render",
    apply: "serve",
    async configureServer(server) {
      const { NativeEngine } = await server.ssrLoadModule("/src/node/native-engine.ts");
      const { createRenderHandler } = await server.ssrLoadModule("/src/node/render-server.ts");
      const engine = new NativeEngine();
      const handle = createRenderHandler(engine);
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? "").split("?")[0];
        if (!url.startsWith("/api/")) return next();
        try {
          if (!(await handle(req, res, url.slice(4)))) next();
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), nativeRenderService()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  worker: { format: "es" },
  build: { chunkSizeWarningLimit: 1500 },
});
