import crypto from "node:crypto";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";

export type AiProviderMode = "local" | "ollama" | "openai_compatible" | "gemini";
export type ResolvedAiProvider = "local" | "ollama" | "openai_compatible" | "gemini";

export const LOCAL_ENGINE_MODEL = "twiggy-rule-engine-v1";

let ephemeralSecret: string | null = null;

let warnedMissingJwtSecret = false;

export function getJwtSecret(): string {
  const fromEnv = process.env.JWT_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  if (process.env.NODE_ENV === "production" && !warnedMissingJwtSecret) {
    warnedMissingJwtSecret = true;
    console.warn(
      "[twiggy-genie] WARNING: JWT_SECRET is not set (or shorter than 16 chars) in production. Tokens will invalidate on container restart.",
    );
  }
  if (!ephemeralSecret) {
    // Generate a process-local random secret when JWT_SECRET is not configured.
    // Set JWT_SECRET in production so tokens survive server restarts.
    ephemeralSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralSecret;
}

export function getDatabasePath(): string {
  const configured = process.env.DATABASE_PATH?.trim();
  if (configured === ":memory:") return ":memory:";
  if (configured) return path.resolve(process.cwd(), configured);
  return path.resolve(process.cwd(), "data", "twiggy-genie.sqlite");
}

export function getDatasetDir(): string {
  return path.resolve(process.cwd(), "data", "dataset");
}

let cachedAi: GoogleGenAI | null = null;
let cachedAiKey: string | null = null;

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAi || cachedAiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedAiKey = apiKey;
  }
  return cachedAi;
}

export function getAiProviderMode(): AiProviderMode {
  const raw = process.env.AI_PROVIDER?.trim().toLowerCase();
  if (raw === "ollama") return "ollama";
  if (raw === "openai_compatible" || raw === "openai-compatible" || raw === "self_hosted" || raw === "self-hosted") {
    return "openai_compatible";
  }
  if (raw === "gemini") return "gemini";
  // Default to the independent built-in rule-based engine:
  // never require or silently fall back to Gemini or any external paid API.
  return "local";
}

export function validateModelEndpointUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // Block cloud metadata endpoint even for operator-configured URLs
    if (parsed.hostname === "169.254.169.254" || parsed.hostname === "metadata.google.internal") {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function isOllamaExplicitlyConfigured(): boolean {
  return Boolean(process.env.OLLAMA_BASE_URL?.trim());
}

export function getOllamaBaseUrl(): string {
  const configured = process.env.OLLAMA_BASE_URL?.trim();
  if (configured) {
    return validateModelEndpointUrl(configured) ?? "";
  }
  return "http://127.0.0.1:11434";
}

export function getOllamaModel(): string {
  return process.env.OLLAMA_MODEL?.trim() || "qwen2.5:7b";
}

export function getSelfHostedBaseUrl(): string | null {
  const configured = process.env.SELF_HOSTED_LLM_BASE_URL?.trim();
  if (!configured) return null;
  return validateModelEndpointUrl(configured);
}

export function getSelfHostedModel(): string {
  return process.env.SELF_HOSTED_LLM_MODEL?.trim() || "local-model";
}

export function getSelfHostedApiKey(): string | null {
  const key = process.env.SELF_HOSTED_LLM_API_KEY?.trim();
  return key || null;
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || "gemini-helium";
}

export function getGeminiThinkingLevel(): "minimal" | "low" | "medium" | "high" | undefined {
  const raw = process.env.GEMINI_THINKING_LEVEL?.trim().toLowerCase();
  if (raw === "minimal" || raw === "low" || raw === "medium" || raw === "high") {
    return raw;
  }
  return "low";
}

export function getLlmTimeoutMs(): number {
  const raw = Number(process.env.LLM_TIMEOUT_MS ?? process.env.GEMINI_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 5_000 && raw <= 300_000) {
    return Math.round(raw);
  }
  return 60_000;
}

export function getGeminiTimeoutMs(): number {
  return getLlmTimeoutMs();
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function getAppBaseUrl(fallbackHost?: string, protocol = "http"): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/$/, "");
  const port = MCP_PORT_REF.port || Number(process.env.PORT || 3000);
  return `${protocol}://${fallbackHost || `localhost:${port}`}`.replace(/\/$/, "");
}

export const MCP_PORT_REF = { port: 3000 };
