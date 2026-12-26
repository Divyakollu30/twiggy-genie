import "dotenv/config";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { createApiApp } from "./server/index.ts";
import { MCP_PORT_REF } from "./server/env.ts";
import { startOrderLifecycleSimulator } from "./server/commerce.ts";
import { closePgPool } from "./src/db/index.ts";

const PORT = Number(process.env.PORT || 3000);
MCP_PORT_REF.port = PORT;

async function startServer() {
  const app = createApiApp();
  startOrderLifecycleSimulator();
  const isProd = process.env.NODE_ENV === "production";

  // Serve MCP documentation statically before Vite/SPA catch-all
  const docsDir = path.resolve(process.cwd(), "docs");
  if (fs.existsSync(docsDir)) {
    app.use("/docs", express.static(docsDir));
  }

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build missing. Run npm run build.");
      }
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Twiggy Genie running on http://0.0.0.0:${PORT}`);
    console.log(`MCP Streamable HTTP endpoint: http://0.0.0.0:${PORT}/mcp`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down Twiggy Genie cleanly…`);
    server.close(async () => {
      await closePgPool();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch((err) => {
  console.error("Failed to start Twiggy Genie server:", err);
  process.exit(1);
});
