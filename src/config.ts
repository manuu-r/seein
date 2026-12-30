import path from "node:path";
import { z } from "zod";

const BooleanString = z
  .enum(["true", "false"])
  .default("true")
  .transform((value) => value === "true");

const AutoResumeString = z
  .enum(["true", "false"])
  .default("true")
  .transform((value) => value === "true");

const DisabledBooleanString = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

const ConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(8787),
  PUBLIC_BASE_URL: z.url().default("http://localhost:8787"),
  // The browser used for visual QA can use a private loopback address while the
  // public address sits behind an identity-aware proxy such as Google IAP.
  RENDER_BASE_URL: z.url().optional(),
  DATA_ROOT: z.string().default("./data"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  LOG_FORMAT: z.enum(["pretty", "json"]).default("pretty"),
  // Polling endpoints swamp Docker logs and hide the expensive operations. They
  // remain opt-in for low-level HTTP troubleshooting.
  LOG_HTTP_REQUESTS: DisabledBooleanString,
  AI_PROVIDER: z.enum(["gemini", "openai"]).default("gemini"),
  OPENAI_API_KEY: z.string().trim().optional(),
  OPENAI_MODEL: z.string().trim().min(1).default("gpt-5.6-terra"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_RESEARCH_MODEL: z.string().default("gemini-3.7-flash"),
  GEMINI_REFERENCE_MODEL: z.string().default("gemini-3.1-flash-image"),
  GEMINI_PLANNER_MODEL: z.string().default("gemini-3.7-flash"),
  GEMINI_INSPECTOR_MODEL: z.string().default("gemini-3.7-flash"),
  CONTEXT_DRIVER: z.enum(["clickhouse", "memory"]).default("clickhouse"),
  CLICKHOUSE_URL: z.url().default("http://localhost:8123"),
  CLICKHOUSE_DATABASE: z.string().default("seein"),
  CLICKHOUSE_USERNAME: z.string().default("default"),
  CLICKHOUSE_PASSWORD: z.string().default(""),
  PLAYWRIGHT_HEADLESS: BooleanString,
  PLAYWRIGHT_EXECUTABLE_PATH: z.string().default(""),
  // firecrawl | gemini | none. Gemini's image-search grounding returns no chunks
  // upstream, so per-object reference images come from a dedicated search driver.
  REFERENCE_SEARCH_DRIVER: z.enum(["firecrawl", "gemini", "none"]).default("firecrawl"),
  FIRECRAWL_API_KEY: z.string().optional(),
  FIRECRAWL_SEARCH_URL: z.url().default("https://api.firecrawl.dev/v2/search"),
  // Reference images retrieved per object study, and how many of those are sent to
  // the planner. The planner bound is lower because every image costs input tokens.
  REFERENCE_IMAGES_PER_OBJECT: z.coerce.number().int().min(1).max(6).default(3),
  PLANNER_REFERENCE_IMAGES_PER_OBJECT: z.coerce.number().int().min(0).max(4).default(2),
  REFERENCE_IMAGE_MIN_EDGE: z.coerce.number().int().min(0).max(4096).default(400),
  REFERENCE_MAX_COUNT: z.coerce.number().int().min(0).max(64).default(48),
  REFERENCE_MAX_BYTES: z.coerce.number().int().min(1024).default(8_000_000),
  // Long-running autonomous quality supervision is constrained by both wall time
  // and action/API budgets. Passing state/view targets do not consume actions.
  WORKFLOW_MAX_ITERATIONS: z.coerce.number().int().min(1).max(128).default(64),
  // A normal local run should finish quickly. Longer unattended sessions are an
  // explicit run-policy choice (for example 240 minutes), not the default.
  WORKFLOW_MAX_RUNTIME_MINUTES: z.coerce.number().int().min(1).max(360).default(30),
  WORKFLOW_MAX_LOGICAL_AI_CALLS: z.coerce.number().int().min(4).max(1000).default(240),
  // This covers all successful Gemini responses for one project, including
  // clarification, research, generation, retries, and visual QA. It is high
  // enough for a detailed multimodal module while preventing a stalled project
  // from spending indefinitely.
  WORKFLOW_MAX_GEMINI_TOKENS_PER_PROJECT: z.coerce.number().int().min(100_000).max(20_000_000).default(2_000_000),
  // A browser/runtime failure can request a source repair, but never more than
  // this many times independently of the broader QA action/time budgets.
  WORKFLOW_MAX_RENDER_RECOVERIES: z.coerce.number().int().min(0).max(6).default(2),
  WORKFLOW_STALL_WINDOW: z.coerce.number().int().min(2).max(12).default(3),
  WORKFLOW_MIN_QUALITY_DELTA: z.coerce.number().min(0).max(0.25).default(0.015),
  WORKFLOW_MIN_RECOGNIZABILITY: z.coerce.number().min(0).max(1).default(0.82),
  WORKFLOW_MIN_DOMAIN_FIDELITY: z.coerce.number().min(0).max(1).default(0.78),
  WORKFLOW_MIN_VISUAL_QUALITY: z.coerce.number().min(0).max(1).default(0.72),
  WORKFLOW_MIN_CONSTRUCTION_COMPLETENESS: z.coerce.number().min(0).max(1).default(0.9),
  WORKFLOW_PROVIDER_RETRIES: z.coerce.number().int().min(1).max(8).default(4),
  WORKFLOW_RETRY_BASE_MS: z.coerce.number().int().min(0).max(30_000).default(1000),
  WORKFLOW_AUTO_RESUME_INTERRUPTED: AutoResumeString,
  WORKFLOW_MAX_QA_TARGETS: z.coerce.number().int().min(1).max(48).default(24),
  WORKFLOW_MAX_RESEARCH_ROUNDS: z.coerce.number().int().min(1).max(3).default(2),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(overrides: NodeJS.ProcessEnv = process.env) {
  const config = ConfigSchema.parse(overrides);
  if (config.AI_PROVIDER === "openai" && config.REFERENCE_SEARCH_DRIVER === "gemini") {
    throw new Error("OpenAI supports REFERENCE_SEARCH_DRIVER=firecrawl or none");
  }
  return {
    ...config,
    DATA_ROOT: path.resolve(config.DATA_ROOT),
    RENDER_BASE_URL: config.RENDER_BASE_URL ?? config.PUBLIC_BASE_URL,
    GEMINI_API_KEY: config.GEMINI_API_KEY ?? "",
    FIRECRAWL_API_KEY: config.FIRECRAWL_API_KEY ?? "",
  };
}
