import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = "http://localhost:3000";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/auth": api,
      "/me": api,
      "/rtc": api,
      "/messages": api,
      "/users": api,
      "/conversations": api,
      "/notes": api,
      "/media": api,
      "/ws": { target: api, ws: true },
    },
  },
});
