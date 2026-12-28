import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { travelMiddleware } from "./scripts/travel-drive.mjs";
import { receiptMiddleware } from "./scripts/receipt-api.mjs";
import { signatureMiddleware } from "./scripts/signatures.mjs";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  const url = env.VITE_SUPABASE_URL?.trim();
  if ((key || url) && (!key?.startsWith("sb_publishable_") || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url))) {
    throw new Error("Lab Portal requires a Supabase project URL and a public sb_publishable_ key.");
  }
  return {
    plugins: [react(), {
      name: "local-travel-drive",
      configureServer(server) {
        server.middlewares.use(travelMiddleware(env));
        server.middlewares.use(receiptMiddleware(env));
        server.middlewares.use(signatureMiddleware(env));
      },
    }],
    base: process.env.VITE_BASE_PATH || "/",
  };
});
