// SPDX-License-Identifier: AGPL-3.0-only
import type { Model } from "../../intelligence-economy/src/index.ts";
import type { EconomyRequest } from "./economia-authorization.ts";
import type { OfficialProvider } from "./economia-execution.ts";

// The prompt and credentials are server-owned and scoped to one execution.
// UTF-8 byte count plus framing margin is deliberately conservative for plain text.
// Only explicitly allowlisted model IDs with verified byte-level tokenization
// and Chat Completions support may be configured.
export function openAITextProvider(options: {
  apiKey: string;
  prompt: string;
  allowedModels: readonly string[];
  fetcher?: typeof fetch;
}): OfficialProvider<string> {
  const { apiKey, prompt, fetcher = fetch } = options;
  const allowed = new Set(options.allowedModels);
  if (!apiKey.trim() || !prompt.trim() || !allowed.size) throw new Error("Invalid adapter configuration");
  function validateBeforeDispatch(model: Model, request: EconomyRequest): void {
    if (!model.authorized || model.provider !== "openai" || !allowed.has(model.id))
      throw new Error("Unauthorized OpenAI model");
    const { input, output } = request.usage;
    if (!Number.isSafeInteger(input) || !Number.isSafeInteger(output) ||
        output < 1 || output > 16384 || input < new TextEncoder().encode(prompt).length + 128)
      throw new Error("OpenAI token ceiling rejected");
  }
  return {
    validateBeforeDispatch,
    async execute(model, request) {
      validateBeforeDispatch(model, request);
      const { output } = request.usage;
      const response = await fetcher("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(60000),
        headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ model: model.id, messages: [{ role: "user", content: prompt }],
          max_completion_tokens: output, n: 1, stream: false, store: false }),
      });
      if (!response.ok) throw new Error("OpenAI request failed: " + response.status);
      const body = await response.json();
      const actual = { input: body.usage?.prompt_tokens, output: body.usage?.completion_tokens };
      if (!Number.isSafeInteger(actual.input) || actual.input < 0 ||
          !Number.isSafeInteger(actual.output) || actual.output < 0 ||
          !Number.isSafeInteger(actual.input + actual.output))
        throw new Error("OpenAI usage unavailable");
      // Return confirmed usage even if the response has no text (e.g. refusal).
      const content = body.choices?.[0]?.message?.content;
      return { result: typeof content === "string" ? content : "", usage: actual };
    },
  };
}
