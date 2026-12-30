import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { InspectionSchema } from "../contracts.js";
import type { Candidate, GenerateContentConfig } from "@google/genai";
import { recordGeminiResponse } from "./gemini-usage.js";

// The orchestrator owns view identity. Keep every model-produced field required.
const inspectionFormat = zodTextFormat(
  InspectionSchema.omit({ targetId: true, stateId: true, viewId: true }),
  "visual_inspection",
);

export interface WorkflowRequest {
  inspection?: boolean;
  model: string;
  contents: string | Array<{
    role: "user";
    parts: Array<{ text: string } | { inlineData: { data: string; mimeType: string } }>;
  }>;
  config: GenerateContentConfig;
}

export class OpenAIClient {
  private readonly client: OpenAI;

  constructor(apiKey: string, private readonly model: string) {
    if (!apiKey) throw new Error("OPENAI_API_KEY is required for AI_PROVIDER=openai");
    // The orchestrator owns retries and the project budget.
    this.client = new OpenAI({ apiKey, maxRetries: 0 });
  }

  async generate({ contents, config, inspection }: WorkflowRequest): Promise<{ text: string; candidates: Candidate[] }> {
    const schema = config.responseJsonSchema;
    // JSON mode checks input messages independently of the instructions field.
    const directive = "Return only a JSON object matching the provided schema.";
    const input = typeof contents === "string"
      ? (schema ? directive + "\n\n" + contents : contents)
      : contents.map(({ role, parts }) => ({
          role,
          content: [
            ...(schema ? [{ type: "input_text" as const, text: directive }] : []),
            ...parts.map(part => "text" in part
              ? { type: "input_text" as const, text: part.text }
              : {
                  type: "input_image" as const,
                  image_url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`,
                  detail: "high" as const,
                }),
          ],
        }));
    const search = Boolean(config.tools?.length);
    const level = config.thinkingConfig?.thinkingLevel;
    const { response } = await recordGeminiResponse(async () => {
      // Receive headers immediately, including while the model is reasoning.
      // The SDK's fetch timeout ends at the headers. Bound the entire stream too.
      const signal = config.abortSignal ?? AbortSignal.timeout(OpenAI.DEFAULT_TIMEOUT);
      const stream = await this.client.responses.create({
        stream: true,
        model: this.model,
        input,
        store: false,
        reasoning: { effort: level === "HIGH" ? "high" : level === "MEDIUM" ? "medium" : "low" },
        ...(search ? { tools: [{ type: "web_search" as const }], tool_choice: "required" as const } : {}),
        // The shared schemas have optional fields and tuples. Validate with the
        // original Zod contracts after decoding instead of changing their shape.
        ...(inspection ? { text: { format: inspectionFormat } } : schema ? {
          instructions: "Return only a JSON object matching this JSON Schema: " + JSON.stringify(schema),
          text: { format: { type: "json_object" as const } },
        } : {}),
      }, { signal });
      let response: OpenAI.Responses.Response | undefined;
      for await (const event of stream) {
        if (event.type === "error") throw new Error("OpenAI stream error: " + event.message);
        // Only the terminal event has the complete text, annotations and usage.
        if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") {
          response = event.response;
          break;
        }
      }
      signal.throwIfAborted();
      if (!response) throw new Error("OpenAI stream ended without a final response");
      const usage = response.usage;
      const thoughts = usage?.output_tokens_details?.reasoning_tokens ?? 0;
      return {
        response,
        usageMetadata: usage && {
          promptTokenCount: usage.input_tokens,
          candidatesTokenCount: usage.output_tokens - thoughts,
          thoughtsTokenCount: thoughts,
          totalTokenCount: usage.total_tokens,
        },
      };
    });
    if (response.status !== "completed") {
      throw new Error(`OpenAI response ${response.status}: ${response.incomplete_details?.reason ?? response.error?.code ?? "unknown"}`);
    }
    const groundingChunks = [];
    let text = "";
    for (const item of response.output) {
      if (item.type !== "message") continue;
      for (const part of item.content) {
        if (part.type === "refusal") throw new Error("OpenAI declined the workflow request");
        text += part.text;
        for (const citation of part.annotations) {
          if (citation.type === "url_citation" && /^https?:\/\//i.test(citation.url)) {
            groundingChunks.push({ web: { uri: citation.url, title: citation.title } });
          }
        }
      }
    }
    if (search && !groundingChunks.length) throw new Error("OpenAI web search returned no cited sources");
    if (!text) throw new Error("OpenAI returned an empty response");
    return { text, candidates: [{ groundingMetadata: { groundingChunks } }] };
  }
}
