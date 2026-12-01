import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { clearCapacityRouteCache, streamAntigravity } from "../src/stream/stream.js";
import { ANTIGRAVITY_MODELS } from "../src/models/index.js";

const savedFetch = globalThis.fetch;
const savedPrewarm = process.env.ANTIGRAVITY_NO_PREWARM;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const isolatedHome = mkdtempSync(join(tmpdir(), "antigravity-recovery-test-"));
// accounts.ts prefers PI_CODING_AGENT_DIR over HOME. Without isolation the real
// account store leaks in and a suspended login fails over to another real login.
process.env.PI_CODING_AGENT_DIR = isolatedHome;
process.env.ANTIGRAVITY_NO_PREWARM = "1";
const bodies: any[] = [];
const model = { ...ANTIGRAVITY_MODELS[0], api: "antigravity", provider: "antigravity" } as Model<Api>;
const options = { apiKey: JSON.stringify({ token: "test", projectId: "test-project" }), sessionId: "recovery-test" };
try {
  let calls = 0;
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (++calls === 1) throw new Error("fetch failed");
    return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\ndata: [DONE]\n\n');
  }) as typeof fetch;
  const first = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(first.stopReason, "stop", first.errorMessage);
  assert.equal(calls, 2, "transport errors try the next endpoint");
  assert.notEqual(bodies[0].request.sessionId, bodies[1].request.sessionId);
  const second = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(second.stopReason, "stop", second.errorMessage);
  assert.notEqual(bodies[1].request.sessionId, bodies[2].request.sessionId);

  let suspensionCalls = 0;
  globalThis.fetch = async () => {
    suspensionCalls++;
    return Response.json(
      {
        error: {
          message: "Permission denied",
          details: [
            {
              reason: "TOS_VIOLATION",
              metadata: { appeal_url: "https://forms.gle/hGzM9MEUv2azZsrb9" },
            },
          ],
        },
      },
      { status: 403 },
    );
  };
  const suspended = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(suspended.stopReason, "error");
  assert.match(suspended.errorMessage ?? "", /follow Google's appeal instructions/);
  assert.match(suspended.errorMessage ?? "", /https:\/\/forms\.gle\/hGzM9MEUv2azZsrb9/);
  assert.equal(suspensionCalls, 1, "account suspension is terminal on a cached route");

  clearCapacityRouteCache();
  suspensionCalls = 0;
  globalThis.fetch = async () => {
    suspensionCalls++;
    return new Response("This service has been disabled on this account for violation of the Terms of Service.", {
      status: 403,
    });
  };
  const suspendedWithoutCache = await streamAntigravity(model, { messages: [] }, options).result();
  assert.match(suspendedWithoutCache.errorMessage ?? "", /follow Google's appeal instructions/);
  assert.ok(!/forms\.gle/.test(suspendedWithoutCache.errorMessage ?? ""), "no link when Google sends none");
  assert.equal(suspensionCalls, 1, "account suspension is terminal on the first endpoint");

  globalThis.fetch = (async () => { throw new Error("transport timed out"); }) as typeof fetch;
  const failed = await streamAntigravity(model, { messages: [] }, options).result();
  assert.match(failed.errorMessage ?? "", /timed out/);
  const controller = new AbortController();
  controller.abort();
  let abortCalls = 0;
  globalThis.fetch = (async () => { abortCalls++; throw new Error("cancelled"); }) as typeof fetch;
  const aborted = await streamAntigravity(model, { messages: [] }, { ...options, signal: controller.signal }).result();
  assert.equal(aborted.stopReason, "aborted");
  assert.ok(abortCalls <= 1, "caller cancellation never falls through endpoints");

  // A malformed tool call is a server-side generation failure: the call never
  // reached pi, so the identical request is replayed under a fresh session.
  let malformedCalls = 0;
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    malformedCalls++;
    const finishReason = malformedCalls === 1 ? "MALFORMED_FUNCTION_CALL" : "STOP";
    const text = malformedCalls === 1 ? "Запускаю проверку" : "ok";
    return new Response(
      `data: {"response":{"candidates":[{"content":{"parts":[{"text":${JSON.stringify(text)}}]},"finishReason":"${finishReason}"}]}}\n\ndata: [DONE]\n\n`,
    );
  }) as typeof fetch;
  const recovered = streamAntigravity(model, { messages: [] }, options);
  const events: any[] = [];
  for await (const event of recovered) events.push(event);
  const recoveredResult = await recovered.result();
  assert.equal(malformedCalls, 2, "a malformed function call is retried");
  assert.equal(recoveredResult.stopReason, "stop", recoveredResult.errorMessage);
  assert.equal(
    events.filter((event) => event.type === "start").length,
    1,
    "a retry never announces a second start",
  );
  assert.equal(
    JSON.stringify(recoveredResult.content),
    JSON.stringify([{ type: "text", text: "ok" }]),
    "the rejected attempt is dropped from the final message",
  );
  assert.notEqual(
    bodies[bodies.length - 1].request.sessionId,
    bodies[bodies.length - 2].request.sessionId,
    "the retry replays under a fresh upstream session",
  );

  globalThis.fetch = (async () =>
    new Response(
      'data: {"response":{"candidates":[{"content":{"parts":[{"text":"x"}]},"finishReason":"MALFORMED_FUNCTION_CALL"}]}}\n\ndata: [DONE]\n\n',
    )) as typeof fetch;
  const exhausted = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(exhausted.stopReason, "error");
  // The reason is carried verbatim; the wording stays cause-neutral because
  // TOO_MANY_TOOL_CALLS reaches the same message without a parse failure.
  assert.match(exhausted.errorMessage ?? "", /rejected the model's tool call 3 times/);
  assert.match(exhausted.errorMessage ?? "", /MALFORMED_FUNCTION_CALL/);
} finally {
  globalThis.fetch = savedFetch;
  clearCapacityRouteCache();
  if (savedPrewarm === undefined) delete process.env.ANTIGRAVITY_NO_PREWARM;
  else process.env.ANTIGRAVITY_NO_PREWARM = savedPrewarm;
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(isolatedHome, { recursive: true, force: true });
}
console.log(
  "stream recovery: endpoint fallback, fresh identity, transport errors, cancellation and malformed-call retries passed",
);
