import { defineConfig } from "vite";

// The dashboard is a separate web server from the orchestrator. It reads the
// same SQLite database at store/claudeclaw.db (WAL mode means it can read
// while the orchestrator writes). See src/dashboard/ for the served app.
export default defineConfig({
  root: "src/dashboard",
  server: {
    port: 5173,
    proxy: {
      // The dashboard API is served by the orchestrator's embedded HTTP server.
      "/api": "http://localhost:8787",
    },
  },
  build: {
    outDir: "../../store/dashboard-dist",
    emptyOutDir: true,
  },
});
