import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIClient } from "../src/ai/openai.js";
import { ProviderWorkflowAI } from "../src/ai/workflow-ai.js";
import { withGeminiUsageScope } from "../src/ai/gemini-usage.js";
import { InspectionSchema } from "../src/contracts.js";
import { loadConfig } from "../src/config.js";

function mockResponse(text: string, annotations: unknown[] = [], status = "completed") {
  const response = {
    object: "response", status,
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations }] }],
    usage: { input_tokens: 20, output_tokens: 15, output_tokens_details: { reasoning_tokens: 5 }, total_tokens: 35 },
  };
  const events = [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_text.delta", delta: "partial text" },
    { type: "response." + status, response },
  ];
  const request = vi.fn(async (_url: unknown, _options: RequestInit) => new Response(
    events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } },
  ));
  vi.stubGlobal("fetch", request);
  return () => JSON.parse(String(request.mock.calls[0]?.[1].body));
}

afterEach(() => vi.unstubAllGlobals());

describe("OpenAI workflow", () => {
  it("requires a provider key and keeps old Gemini configurations working", () => {
    expect(loadConfig({}).AI_PROVIDER).toBe("gemini");
    expect(() => new ProviderWorkflowAI(loadConfig({ AI_PROVIDER: "openai" }))).toThrow("OPENAI_API_KEY");
    expect(() => loadConfig({ AI_PROVIDER: "openai", REFERENCE_SEARCH_DRIVER: "gemini" })).toThrow();
  });

  it("clarifies without Gemini and meters reasoning once", async () => {
    const body = mockResponse(JSON.stringify({
      summary: "Clarify anatomy", uncertainties: ["Region"],
      questions: [{ id: "region", dimension: "subject", question: "Which region?", reason: "Sets the anatomy" }],
    }));
    const config = loadConfig({ AI_PROVIDER: "openai", OPENAI_API_KEY: "test" });
    expect(config.REFERENCE_SEARCH_DRIVER).toBe("firecrawl");
    const ai = new ProviderWorkflowAI(config);
    const scope = { beforeRequest: vi.fn(), recordResponse: vi.fn() };
    const result = await withGeminiUsageScope(scope, () => ai.clarify("Anatomy", {
      userId: "test", preferences: [], updatedAt: new Date().toISOString(),
    }));
    expect(result.questions[0]?.id).toBe("region");
    expect(body().input).toMatch(/\bJSON\b/i);
    expect(body()).toMatchObject({ model: "gpt-5.6-terra", stream: true, store: false, text: { format: { type: "json_object" } } });
    expect(scope.beforeRequest).toHaveBeenCalledOnce();
    expect(scope.recordResponse).toHaveBeenCalledWith(expect.objectContaining({
      promptTokens: 20, candidateTokens: 10, thoughtsTokens: 5, totalTokens: 35,
    }));
  });

  it("uses citation annotations for grounding and ignores links in prose", async () => {
    const body = mockResponse("https://uncited.example", [
      { type: "url_citation", url: "https://source.example", title: "Atlas" },
    ]);
    const result = await new OpenAIClient("test", "gpt-5.6-terra").generate({
      model: "unused", contents: "Research", config: { tools: [{ googleSearch: {} }] },
    });
    expect(body()).toMatchObject({ tools: [{ type: "web_search" }], tool_choice: "required" });
    expect(result.candidates[0]?.groundingMetadata?.groundingChunks).toEqual([
      { web: { uri: "https://source.example", title: "Atlas" } },
    ]);
  });

  it("never accepts a truncated stream even if a delta looks like valid JSON", async () => {
    vi.stubGlobal("fetch", async () => new Response(
      'data: {"type":"response.output_text.delta","delta":"{}"}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    await expect(new OpenAIClient("test", "gpt-5.6-terra").generate({
      model: "unused", contents: "Generate", config: { responseJsonSchema: { type: "object" } },
    })).rejects.toThrow("without a final response");
  });

  it("interrupts a stalled body when the generation deadline expires after headers", async () => {
    const deadline = new AbortController();
    vi.stubGlobal("fetch", async (_url: unknown, options: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          options.signal!.addEventListener("abort", () => controller.close());
          setTimeout(() => deadline.abort(new Error("generation deadline")), 10);
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    await expect(new OpenAIClient("test", "gpt-5.6-terra").generate({
      model: "unused", contents: "Generate", config: { abortSignal: deadline.signal },
    })).rejects.toThrow("generation deadline");
  });

  it("passes screenshots as data URLs and rejects partial responses", async () => {
    const body = mockResponse("{}", [], "incomplete");
    await expect(new OpenAIClient("test", "gpt-5.6-terra").generate({
      model: "unused", config: { responseJsonSchema: { type: "object" } }, contents: [{ role: "user", parts: [
        { text: "Inspect" }, { inlineData: { data: "YWJj", mimeType: "image/png" } },
      ] }],
    })).rejects.toThrow("incomplete");
    expect(body().input[0].content).toMatchObject([
      { type: "input_text", text: expect.stringMatching(/\bJSON\b/i) },
      { type: "input_text", text: "Inspect" },
      { type: "input_image", image_url: "data:image/png;base64,YWJj" },
    ]);
  });
});

it("constrains visual QA category and study count at the provider boundary", async () => {
  const body = mockResponse("{}");
  await new OpenAIClient("test", "gpt-5.6-terra").generate({
    model: "unused", inspection: true, contents: "Inspect", config: { responseJsonSchema: {} },
  });
  const format = body().text.format;
  expect(format).toMatchObject({ type: "json_schema", strict: true, name: "visual_inspection" });
  expect(format.schema.additionalProperties).toBe(false);
  expect(format.schema.properties.category.enum).toEqual(InspectionSchema.shape.category.options);
  expect(format.schema.properties.assessment.properties.targetStudyIds.maxItems).toBe(8);
  expect(format.schema.required).toEqual(Object.keys(format.schema.properties));
  expect(format.schema.properties).not.toHaveProperty("targetId");
});
