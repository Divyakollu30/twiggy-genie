import "dotenv/config";
import express from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createApiApp } from "./server/index.ts";
import { MCP_PORT_REF } from "./server/env.ts";
import {
  startOrderLifecycleSimulator,
  stopOrderLifecycleSimulator,
} from "./server/commerce.ts";
import { closePgPool } from "./src/db/index.ts";
import { initializeDatabase } from "./server/db.ts";

const PORT = Number(process.env.PORT || 3000);
MCP_PORT_REF.port = PORT;

async function startServer() {
  await initializeDatabase();
  const app = createApiApp();
  startOrderLifecycleSimulator();
  const isProd = process.env.NODE_ENV === "production";

  // Serve MCP documentation statically before Vite/SPA catch-all
  const docsDir = path.resolve(process.cwd(), "docs");
  if (fs.existsSync(docsDir)) {
    app.use("/docs", express.static(docsDir));
  }

  let devHttpServer: http.Server | null = null;
  if (!isProd) {
    devHttpServer = http.createServer(app);
    const disableHmr =
      process.env.DISABLE_HMR === "true" || Boolean(process.env.K_SERVICE);
    if (disableHmr) {
      // Vite 8 still emits WebSocket connection code inside /@vite/client
      // even when server.ws and server.hmr are false. Serve a clean
      // WebSocket-free dev client module so CSS injection works without opening
      // an unreachable WS connection through AI Studio's preview proxy.
      const noHmrViteClientModule = `
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
const cspNonce =
  "document" in globalThis
    ? document.querySelector("meta[property=csp-nonce]")?.getAttribute("nonce")
    : undefined;
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (cspNonce) style.setAttribute("nonce", cspNonce);
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => {
        lastInsertedStyle = undefined;
      }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll(\`link[rel="stylesheet"][data-vite-dev-id="\${CSS.escape(id)}"]\`).forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
export class ErrorOverlay {}
`;
      app.get("/@vite/client", (_req, res) => {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.send(noHmrViteClientModule);
      });
    }
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: disableHmr ? false : { server: devHttpServer },
        hmr: disableHmr ? false : { server: devHttpServer },
        watch: disableHmr ? null : undefined,
      },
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

  const onListen = () => {
    console.log(`Twiggy Genie running on http://0.0.0.0:${PORT}`);
    console.log(`MCP Streamable HTTP endpoint: http://0.0.0.0:${PORT}/mcp`);
  };
  const server = devHttpServer
    ? devHttpServer.listen(PORT, "0.0.0.0", onListen)
    : app.listen(PORT, "0.0.0.0", onListen);

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down Twiggy Genie cleanly…`);
    stopOrderLifecycleSimulator();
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
