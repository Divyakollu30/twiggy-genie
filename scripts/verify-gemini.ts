import "dotenv/config";
import { getGeminiClient, getGeminiModel, getGeminiTimeoutMs } from "../server/env.ts";
import { classifyGeminiError } from "../server/agent.ts";

async function main() {
  const model = getGeminiModel();
  const timeoutMs = getGeminiTimeoutMs();
  const ai = getGeminiClient();

  if (!ai) {
    console.error("FAIL: GEMINI_API_KEY is not set in the environment.");
    console.error("Set GEMINI_API_KEY in .env (local) or Settings > Secrets (AI Studio) and rerun.");
    process.exit(1);
  }

  console.log(`Checking Gemini connectivity with model "${model}" (timeout ${timeoutMs}ms)…`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
  const started = Date.now();

  try {
    const interaction = await ai.interactions.create(
      {
        model,
        input: "Reply in Hinglish in one short sentence introducing yourself as Twiggy Genie.",
        system_instruction: "You are Twiggy Genie, an independent food ordering assistant.",
        store: false,
      },
      { signal: controller.signal },
    );

    const text = interaction.output_text?.trim() ?? "";
    if (!text) {
      throw new Error("Gemini responded with empty output_text.");
    }

    console.log(`PASS: Connected to Gemini in ${Date.now() - started}ms.`);
    console.log(`Model: ${model}`);
    console.log(`Sample reply: ${text}`);
  } catch (err) {
    const classified = classifyGeminiError(err, model);
    console.error(`FAIL [${classified.code}] (HTTP ${classified.status}): ${classified.message}`);
    process.exit(1);
  } finally {
    clearTimeout(timer);
  }
}

main();
