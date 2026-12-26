import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { resetDbForTests } from "../server/db.ts";
import { registerUser } from "../server/auth.ts";
import { createApiApp } from "../server/index.ts";

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

async function parseSseStream(res: Response): Promise<SseEvent[]> {
  expect(res.ok).toBe(true);
  expect(res.body).not.toBeNull();
  const text = await res.text();
  const events: SseEvent[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    events.push({
      event: eventName,
      data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
    });
  }
  return events;
}

async function startTwiggyServer() {
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function closeServer(server: http.Server | null) {
  if (!server) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const ENV_KEYS = [
  "AI_PROVIDER",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "SELF_HOSTED_LLM_BASE_URL",
  "SELF_HOSTED_LLM_MODEL",
  "SELF_HOSTED_LLM_API_KEY",
  "GEMINI_API_KEY",
  "APP_URL",
] as const;

describe("SSE chat stream fix & provider-independent AI architecture", () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let mockLlmServer: http.Server | null = null;
  let appServer: { baseUrl: string; close: () => Promise<void> } | null = null;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    process.env.DATABASE_PATH = ":memory:";
    process.env.WEATHER_DISABLED = "true";
    resetDbForTests(":memory:");
  });

  afterEach(async () => {
    await closeServer(mockLlmServer);
    mockLlmServer = null;
    if (appServer) {
      await appServer.close();
      appServer = null;
    }
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("streams Ollama NDJSON, runs a real /mcp tool, preserves Hinglish multi-turn history, and works with NO GEMINI_API_KEY", async () => {
    const capturedRequests: Array<{
      model?: string;
      messages?: Array<{ role: string; content: string }>;
    }> = [];
    let callIndex = 0;

    const mockApp = express();
    mockApp.use(express.json());
    mockApp.get("/api/tags", (_req, res) => {
      res.json({ models: [{ name: "qwen2.5:7b" }] });
    });
    mockApp.post("/api/chat", (req, res) => {
      capturedRequests.push(req.body);
      res.setHeader("Content-Type", "application/x-ndjson");
      callIndex += 1;

      // Turn 1, Round 1: ask Genie backend to execute real search_restaurants over /mcp
      if (callIndex === 1) {
        res.write(
          JSON.stringify({
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "tc_ollama_1",
                  function: {
                    name: "search_restaurants",
                    arguments: { city: "Bengaluru", openOnly: true, limit: 3 },
                  },
                },
              ],
            },
            done: true,
          }) + "\n",
        );
        res.end();
        return;
      }

      // Turn 1, Round 2: stream Hinglish answer using real tool output
      if (callIndex === 2) {
        res.write(
          JSON.stringify({
            message: { role: "assistant", content: "Bengaluru mein " },
            done: false,
          }) + "\n",
        );
        res.write(
          JSON.stringify({
            message: { role: "assistant", content: "open veg options mil gaye!" },
            done: true,
          }) + "\n",
        );
        res.end();
        return;
      }

      // Turn 2: confirm previous turn history arrived
      res.write(
        JSON.stringify({
          message: { role: "assistant", content: "Ji bilkul, pichle results ke hisaab se bata raha hoon." },
          done: true,
        }) + "\n",
      );
      res.end();
    });

    mockLlmServer = http.createServer(mockApp);
    await new Promise<void>((resolve) =>
      mockLlmServer!.listen(0, "127.0.0.1", resolve),
    );
    const ollamaPort = (mockLlmServer.address() as AddressInfo).port;

    appServer = await startTwiggyServer();
    process.env.APP_URL = appServer.baseUrl;
    process.env.GEMINI_API_KEY = "";
    process.env.AI_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${ollamaPort}`;
    process.env.OLLAMA_MODEL = "qwen2.5:7b";

    // Register user & create conversation
    const { token } = await registerUser({
      email: "ollama-user@example.com",
      password: "Password123!",
      display_name: "Ollama Tester",
      preferred_city: "Bengaluru",
    });

    const convRes = await fetch(`${appServer.baseUrl}/api/conversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Hinglish Ollama test" }),
    });
    const conv = (await convRes.json()) as { id: string };

    // Turn 1 over REAL HTTP POST /api/conversations/:id/stream
    // Verifies req.on("close") regression is fixed on Node 22!
    const streamRes1 = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message: "Mujhe Bengaluru mein open restaurants dikhao.",
        }),
      },
    );
    const events1 = await parseSseStream(streamRes1);
    const eventNames1 = events1.map((e) => e.event);

    expect(eventNames1).not.toContain("error");
    expect(eventNames1).toContain("user_message");
    expect(eventNames1).toContain("thinking");
    expect(eventNames1).toContain("tool_start");
    expect(eventNames1).toContain("tool_result");
    expect(eventNames1).toContain("text_delta");
    expect(eventNames1).toContain("done");

    const toolResultEvt = events1.find((e) => e.event === "tool_result")!;
    const trace = toolResultEvt.data.trace as {
      name: string;
      ok: boolean;
      transport: string;
      result_summary: string;
    };
    expect(trace.name).toBe("search_restaurants");
    expect(trace.ok).toBe(true);
    expect(trace.transport).toBe("mcp_streamable_http");

    const done1 = events1.find((e) => e.event === "done")!;
    const metrics1 = done1.data.metrics as {
      provider: string;
      model: string;
      estimated_cost_usd: number;
      tool_calls: number;
    };
    expect(metrics1.provider).toBe("ollama");
    expect(metrics1.model).toBe("qwen2.5:7b");
    expect(metrics1.estimated_cost_usd).toBe(0);
    expect(metrics1.tool_calls).toBe(1);

    const streamedText1 = events1
      .filter((e) => e.event === "text_delta")
      .map((e) => String(e.data.text ?? ""))
      .join("");
    expect(streamedText1).toBe("Bengaluru mein open veg options mil gaye!");

    // Turn 2: Multi-turn follow-up sends persisted conversation history to Ollama
    const streamRes2 = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "Inmein se kaunsa sabse best hai?" }),
      },
    );
    const events2 = await parseSseStream(streamRes2);
    expect(events2.map((e) => e.event)).toContain("done");
    expect(events2.map((e) => e.event)).not.toContain("error");

    const turn2SentMessages = capturedRequests[2]?.messages ?? [];
    expect(
      turn2SentMessages.some((m) =>
        m.content.includes("Mujhe Bengaluru mein open restaurants dikhao."),
      ),
    ).toBe(true);
    expect(
      turn2SentMessages.some((m) =>
        m.content.includes("Bengaluru mein open veg options mil gaye!"),
      ),
    ).toBe(true);
    expect(
      turn2SentMessages.some((m) =>
        m.content.includes("Inmein se kaunsa sabse best hai?"),
      ),
    ).toBe(true);

    // Confirm /api/ai/status reports Ollama as active without requiring Gemini
    const statusRes = await fetch(`${appServer.baseUrl}/api/ai/status`);
    const status = (await statusRes.json()) as {
      active_provider: string;
      available: boolean;
      providers: { ollama: { reachable: boolean }; gemini: { configured: boolean } };
    };
    expect(status.available).toBe(true);
    expect(status.active_provider).toBe("ollama");
    expect(status.providers.ollama.reachable).toBe(true);
    expect(status.providers.gemini.configured).toBe(false);
  });

  it("streams self-hosted OpenAI-compatible SSE, assembles chunked tool calls, and forwards Bearer key safely", async () => {
    let seenAuthHeader = "";
    let round = 0;

    const mockApp = express();
    mockApp.use(express.json());
    mockApp.get("/v1/models", (_req, res) => {
      res.json({ data: [{ id: "llama-3.1-8b-instruct" }] });
    });
    mockApp.post("/v1/chat/completions", (req, res) => {
      seenAuthHeader = String(req.headers.authorization ?? "");
      res.setHeader("Content-Type", "text/event-stream");
      round += 1;

      if (round === 1) {
        // Chunked tool_calls delta across two SSE frames
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_self_1",
                      function: { name: "search_restaurants", arguments: '{"city":"' },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { arguments: 'Mumbai","limit":2}' },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "Found Mumbai restaurants " } }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "for you via /mcp." } }],
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });

    mockLlmServer = http.createServer(mockApp);
    await new Promise<void>((resolve) =>
      mockLlmServer!.listen(0, "127.0.0.1", resolve),
    );
    const port = (mockLlmServer.address() as AddressInfo).port;
    const secretToken = "sk-local-test-secret-never-leak";

    appServer = await startTwiggyServer();
    process.env.APP_URL = appServer.baseUrl;
    process.env.GEMINI_API_KEY = "";
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.SELF_HOSTED_LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.SELF_HOSTED_LLM_MODEL = "llama-3.1-8b-instruct";
    process.env.SELF_HOSTED_LLM_API_KEY = secretToken;

    // Ensure /api/ai/status never leaks SELF_HOSTED_LLM_API_KEY
    const statusRes = await fetch(`${appServer.baseUrl}/api/ai/status`);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain(secretToken);

    const { token } = await registerUser({
      email: "selfhosted@example.com",
      password: "Password123!",
      display_name: "Self Hosted Tester",
      preferred_city: "Mumbai",
    });
    const convRes = await fetch(`${appServer.baseUrl}/api/conversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Self-hosted SSE test" }),
    });
    const conv = (await convRes.json()) as { id: string };

    const streamRes = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "Show Mumbai restaurants." }),
      },
    );
    const events = await parseSseStream(streamRes);
    expect(seenAuthHeader).toBe(`Bearer ${secretToken}`);
    expect(events.map((e) => e.event)).not.toContain("error");
    expect(events.map((e) => e.event)).toContain("tool_result");
    expect(events.map((e) => e.event)).toContain("done");

    const done = events.find((e) => e.event === "done")!;
    const metrics = done.data.metrics as { provider: string; estimated_cost_usd: number };
    expect(metrics.provider).toBe("openai_compatible");
    expect(metrics.estimated_cost_usd).toBe(0);
  });

  it("keeps user message persisted on provider error, emits actionable error without fake reply, and recovers on next turn", async () => {
    let shouldFail = true;

    const mockApp = express();
    mockApp.use(express.json());
    mockApp.get("/api/tags", (_req, res) => {
      res.json({ models: [{ name: "qwen2.5:7b" }] });
    });
    mockApp.post("/api/chat", (_req, res) => {
      if (shouldFail) {
        res.status(503).json({ error: "Model temporarily busy" });
        return;
      }
      res.setHeader("Content-Type", "application/x-ndjson");
      res.write(
        JSON.stringify({
          message: { role: "assistant", content: "Recovered cleanly!" },
          done: true,
        }) + "\n",
      );
      res.end();
    });

    mockLlmServer = http.createServer(mockApp);
    await new Promise<void>((resolve) =>
      mockLlmServer!.listen(0, "127.0.0.1", resolve),
    );
    const port = (mockLlmServer.address() as AddressInfo).port;

    appServer = await startTwiggyServer();
    process.env.APP_URL = appServer.baseUrl;
    process.env.GEMINI_API_KEY = "";
    process.env.AI_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.OLLAMA_MODEL = "qwen2.5:7b";

    const { token } = await registerUser({
      email: "recovery@example.com",
      password: "Password123!",
      display_name: "Recovery Tester",
      preferred_city: "Delhi",
    });
    const convRes = await fetch(`${appServer.baseUrl}/api/conversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Recovery test" }),
    });
    const conv = (await convRes.json()) as { id: string };

    // First turn fails with 503 -> honest error event, NO fake assistant message
    const failRes = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "First message during outage" }),
      },
    );
    const failEvents = await parseSseStream(failRes);
    expect(failEvents.map((e) => e.event)).toContain("user_message");
    expect(failEvents.map((e) => e.event)).toContain("error");
    expect(failEvents.map((e) => e.event)).not.toContain("done");

    const afterFailRes = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const afterFail = (await afterFailRes.json()) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(afterFail.messages).toHaveLength(1);
    expect(afterFail.messages[0].role).toBe("user");
    expect(afterFail.messages[0].content).toBe("First message during outage");

    // Provider recovers -> next turn works cleanly
    shouldFail = false;
    const okRes = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "Retry after recovery" }),
      },
    );
    const okEvents = await parseSseStream(okRes);
    expect(okEvents.map((e) => e.event)).toContain("done");
    expect(okEvents.map((e) => e.event)).not.toContain("error");
    const streamed = okEvents
      .filter((e) => e.event === "text_delta")
      .map((e) => String(e.data.text ?? ""))
      .join("");
    expect(streamed).toBe("Recovered cleanly!");
  });

  it("honestly reports unavailable when AI_PROVIDER=ollama is unreachable and GEMINI_API_KEY is unset", async () => {
    appServer = await startTwiggyServer();
    process.env.GEMINI_API_KEY = "";
    process.env.AI_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = "http://127.0.0.1:1";
    delete process.env.SELF_HOSTED_LLM_BASE_URL;

    const statusRes = await fetch(`${appServer.baseUrl}/api/ai/status`);
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      available: boolean;
      active_provider: string | null;
      providers: { ollama: { reachable: boolean }; gemini: { configured: boolean } };
      note: string;
    };
    expect(status.available).toBe(false);
    expect(status.active_provider).toBeNull();
    expect(status.providers.ollama.reachable).toBe(false);
    expect(status.providers.gemini.configured).toBe(false);
    expect(status.note).toMatch(/AI Studio's cloud preview/i);
  });

  it("returns a clear OLLAMA_UNREACHABLE message (never 'Stream cancelled by client') with no Gemini or self-hosted keys", async () => {
    appServer = await startTwiggyServer();
    delete process.env.GEMINI_API_KEY;
    delete process.env.SELF_HOSTED_LLM_BASE_URL;
    delete process.env.SELF_HOSTED_LLM_MODEL;
    delete process.env.SELF_HOSTED_LLM_API_KEY;
    process.env.AI_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = "http://127.0.0.1:1";

    const { token } = await registerUser({
      email: "offline-ollama@example.com",
      password: "Password123!",
      display_name: "Offline Tester",
      preferred_city: "Bengaluru",
    });
    const convRes = await fetch(`${appServer.baseUrl}/api/conversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: "Offline Ollama test" }),
    });
    const conv = (await convRes.json()) as { id: string };

    const streamRes = await fetch(
      `${appServer.baseUrl}/api/conversations/${conv.id}/stream`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: "Hello Genie" }),
      },
    );
    const events = await parseSseStream(streamRes);
    const errEvt = events.find((e) => e.event === "error");
    expect(errEvt).toBeDefined();
    expect(errEvt!.data.code).toBe("OLLAMA_UNREACHABLE");
    expect(String(errEvt!.data.error)).toMatch(/Ollama is unavailable/i);
    expect(String(errEvt!.data.error)).not.toMatch(/stream cancelled by client/i);
    expect(String(errEvt!.data.error)).toMatch(/localhost\/127\.0\.0\.1/i);
  });

  it("actively probes self-hosted OpenAI-compatible reachability and reports unavailable when offline", async () => {
    appServer = await startTwiggyServer();
    delete process.env.GEMINI_API_KEY;
    delete process.env.SELF_HOSTED_LLM_API_KEY;
    process.env.AI_PROVIDER = "openai_compatible";
    process.env.SELF_HOSTED_LLM_BASE_URL = "http://127.0.0.1:1/v1";

    const statusRes = await fetch(`${appServer.baseUrl}/api/ai/status`);
    const status = (await statusRes.json()) as {
      available: boolean;
      active_provider: string | null;
      providers: { openai_compatible: { configured: boolean; reachable: boolean } };
      note: string;
    };
    expect(status.available).toBe(false);
    expect(status.active_provider).toBeNull();
    expect(status.providers.openai_compatible.configured).toBe(true);
    expect(status.providers.openai_compatible.reachable).toBe(false);
    expect(status.note).toMatch(/unreachable/i);
  });
});
