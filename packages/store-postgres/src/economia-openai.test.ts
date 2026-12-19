// SPDX-License-Identifier: AGPL-3.0-only
import { test } from "node:test";
import assert from "node:assert/strict";
import { openAITextProvider } from "./economia-openai.ts";
import type { Model } from "../../intelligence-economy/src/index.ts";
import type { EconomyRequest } from "./economia-authorization.ts";

const model: Model = { id: "test-model", provider: "openai", authorized: true,
  inputMicrosPerMillion: 1, outputMicrosPerMillion: 2, quality: 1, capabilities: ["text"] };
const request: EconomyRequest = { tenant: "tenant-a", reservation: "r1", capability: "text",
  minQuality: 0, maxMicros: 100, usage: { input: 256, output: 32 } };
const options = { apiKey: "fake-test-key", prompt: "Olá", allowedModels: [model.id] };

test("official adapter sends bounded request and returns confirmed usage", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.method, "POST");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_completion_tokens, 32);
    assert.equal(body.store, false);
    assert.equal(body.stream, false);
    assert.equal(body.n, 1);
    assert.equal(body.model, model.id);
    assert.deepEqual(body.messages, [{ role: "user", content: options.prompt }]);
    return Response.json({ usage: { prompt_tokens: 12, completion_tokens: 3 },
      choices: [{ message: { content: "ok" } }] });
  };
  assert.deepEqual(await openAITextProvider({ ...options, fetcher }).execute(model, request),
    { result: "ok", usage: { input: 12, output: 3 } });
  assert.equal(calls, 1);
});

test("unauthorized models and insufficient UTF-8 ceilings never dispatch", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; throw new Error("unexpected dispatch"); };
  const adapter = openAITextProvider({ ...options, fetcher });
  for (const candidate of [{ ...model, authorized: false }, { ...model, provider: "other" },
    { ...model, id: "not-allowed" }]) {
    await assert.rejects(adapter.execute(candidate, request), /Unauthorized/);
  }
  for (const usage of [{ input: 131, output: 32 }, { input: 256, output: 0 },
    { input: 256, output: 16385 }, { input: Infinity, output: 32 }]) {
    await assert.rejects(adapter.execute(model, { ...request, usage }), /token ceiling/);
  }
  assert.equal(calls, 0);
});

test("ambiguous failures are not retried and missing usage is rejected", async () => {
  for (const response of [() => new Response("", { status: 429 }),
    () => Response.json({ choices: [] }),
    () => Response.json({ usage: { prompt_tokens: -1, completion_tokens: 2 } })]) {
    let calls = 0;
    const fetcher: typeof fetch = async () => { calls++; return response(); };
    await assert.rejects(openAITextProvider({ ...options, fetcher }).execute(model, request));
    assert.equal(calls, 1);
  }
});

test("confirmed usage survives a response without text", async () => {
  const fetcher: typeof fetch = async () => Response.json({
    usage: { prompt_tokens: 10, completion_tokens: 2 }, choices: [] });
  assert.deepEqual(await openAITextProvider({ ...options, fetcher }).execute(model, request),
    { result: "", usage: { input: 10, output: 2 } });
});

test("invalid provider usage never becomes a confirmed settlement", async () => {
  for (const usage of [
    { prompt_tokens: "12", completion_tokens: 3 },
    { prompt_tokens: 12, completion_tokens: 0.5 },
    { prompt_tokens: Number.MAX_SAFE_INTEGER + 1, completion_tokens: 3 },
    { prompt_tokens: Number.MAX_SAFE_INTEGER, completion_tokens: 1 },
    { prompt_tokens: 12, completion_tokens: null },
  ]) {
    let calls = 0;
    const fetcher: typeof fetch = async () => {
      calls++;
      return Response.json({ usage, choices: [{ message: { content: "untrusted" } }] });
    };
    await assert.rejects(openAITextProvider({ ...options, fetcher }).execute(model, request),
      /OpenAI usage unavailable/);
    assert.equal(calls, 1);
  }
});
