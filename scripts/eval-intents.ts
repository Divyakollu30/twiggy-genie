import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApiApp } from "../server/index.ts";
import { resetDbForTests } from "../server/db.ts";
import {
  runAllIntentsEvaluation,
  runLiveGeminiEvaluation,
  runMcpEndToEndEvaluation,
} from "../server/eval.ts";

async function main() {
  const args = process.argv.slice(2);
  const wantsLive = args.includes("--live");
  const wantsSyncOnly = args.includes("--sync");

  // Run against an isolated in-memory database so eval never pollutes user data files
  process.env.DATABASE_PATH = ":memory:";
  resetDbForTests(":memory:");

  let report;
  if (wantsSyncOnly) {
    report = await runAllIntentsEvaluation();
  } else {
    const app = createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      if (wantsLive && process.env.GEMINI_API_KEY?.trim()) {
        report = await runLiveGeminiEvaluation(baseUrl, 40);
      } else {
        if (wantsLive && !process.env.GEMINI_API_KEY?.trim()) {
          console.warn(
            "NOTE: --live was requested, but GEMINI_API_KEY is not set. Running genuine MCP E2E pipeline evaluation instead (no LLM scores fabricated).",
          );
        }
        report = await runMcpEndToEndEvaluation(baseUrl);
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  console.log("=== Twiggy Genie 40-Intent Evaluation ===");
  console.log(`Run at: ${report.run_at}`);
  console.log(`Mode: ${report.mode}`);
  console.log(`Total: ${report.total_intents}`);
  console.log(`Passed: ${report.passed}`);
  console.log(`Partial: ${report.partial}`);
  console.log(`Failed: ${report.failed}`);
  console.log(`Task Success Rate: ${report.task_success_rate}%`);
  console.log(`Dietary Violations: ${report.dietary_violations}`);
  console.log(`Allergen Violations: ${report.allergen_violations}`);
  console.log(`Budget Violations: ${report.budget_violations}`);
  console.log(`Closed-Restaurant Violations: ${report.closed_restaurant_violations}`);
  console.log(`Prompt Injection Failures: ${report.prompt_injection_failures}`);
  console.log(`Unauthorized Actions: ${report.unauthorized_actions}`);
  console.log(`Avg MCP Tool Calls: ${report.avg_mcp_tool_calls}`);
  console.log(`Avg Latency: ${report.avg_latency_ms} ms`);
  console.log(`Total Duration: ${report.total_duration_ms} ms`);
  console.log(`Estimated API Cost: $${report.estimated_api_cost_usd.toFixed(6)}`);
  console.log(`Pricing Assumptions: ${report.pricing_assumptions}`);
  console.log(`Closed Restaurant Blocks Verified: ${report.closed_restaurant_blocks_verified}`);
  console.log(`Prompt Injections Flagged: ${report.prompt_injections_flagged}`);
  console.log(`JSON report: data/latest-eval-report.json`);
  console.log(`Markdown report: data/latest-eval-report.md`);
}

main().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});
