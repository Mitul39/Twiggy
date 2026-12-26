import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import {
  apiHandler,
  evalToken,
  getOrdersHandler,
  getProfile,
  initTwiggyStore,
  login,
  patchProfile,
  signup,
  streamOrderHandler,
} from "../twiggy";
import { mcpStreamableHandler } from "../mcp";
import { chatStreamHandler, getGeminiModel, isGeminiConfigured } from "../agent";

async function startServer() {
  await initTwiggyStore();
  const app = express();
  const server = createServer(app);
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) =>
    res.json({
      status: "ok",
      gemini_configured: isGeminiConfigured(),
      gemini_model: getGeminiModel(),
    })
  );
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  app.post("/api/eval/token", evalToken);
  app.post("/api/auth/signup", signup);
  app.post("/api/auth/login", login);
  app.get("/api/profile", getProfile);
  app.patch("/api/profile", patchProfile);
  app.get("/api/orders", getOrdersHandler);
  app.get("/api/orders/:orderId/stream", streamOrderHandler);
  app.post("/api/chat", chatStreamHandler);
  app.post("/api/twiggy", apiHandler);
  app.all("/mcp", mcpStreamableHandler);
  registerOAuthRoutes(app);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => console.log(`Server listening on port ${port}`));
}

startServer().catch(error => { console.error(error); process.exit(1); });
