import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const controlPlane = `http://127.0.0.1:${process.env["NEXUS_CONTROL_PLANE_PORT"] ?? "7701"}`;

// Dev server on loopback port 7700; proxies /api (REST + WebSocket) to the control plane.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: Number(process.env["NEXUS_WEB_PORT"] ?? "7700"),
    strictPort: true,
    proxy: {
      "/api": { target: controlPlane, changeOrigin: false, ws: true },
    },
  },
  test: { environment: "jsdom", include: ["tests/**/*.test.{ts,tsx}"], passWithNoTests: true },
});
