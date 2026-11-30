/**
 * Mid-stream recovery: a break after the response headers (truncated body) is
 * replayed exactly once with the same request, while a second break, an explicit
 * upstream error frame, and caller cancellation are never replayed.
 */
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
const isolatedHome = mkdtempSync(join(tmpdir(), "antigravity-midstream-test-"));
process.env.PI_CODING_AGENT_DIR = isolatedHome;
process.env.ANTIGRAVITY_NO_PREWARM = "1";

const model = { ...ANTIGRAVITY_MODELS[0], api: "antigravity", provider: "antigravity" } as Model<Api>;
const options = {
  apiKey: JSON.stringify({ token: "test", projectId: "test-project" }),
  sessionId: "midstream-test",
};

const complete = (text: string): string =>
  `data: {"response":{"candidates":[{"content":{"parts":[{"text":${JSON.stringify(
    text,
  )}}]},"finishReason":"STOP"}]}}\n\ndata: [DONE]\n\n`;

// No finishReason: the body ends, so the stream is terminated mid-turn.
const truncated = (text: string): string =>
  `data: {"response":{"candidates":[{"content":{"parts":[{"text":${JSON.stringify(
    text,
  )}}]}}]}}\n\n`;

async function streamWith(bodies: Array<string | Error>) {
  clearCapacityRouteCache();
  let calls = 0;
  globalThis.fetch = (async () => {
    const next = bodies[Math.min(calls, bodies.length - 1)] ?? bodies[0];
    calls += 1;
    if (next instanceof Error) throw next;
    return new Response(next);
  }) as typeof fetch;
  const stream = streamAntigravity(model, { messages: [] }, options);
  let startEvents = 0;
  for await (const event of stream) if (event.type === "start") startEvents += 1;
  return { calls, startEvents, result: await stream.result() };
}

try {
  const recovered = await streamWith([truncated("partial"), complete("ok")]);
  assert.equal(recovered.calls, 2, "a truncated stream is replayed exactly once");
  assert.equal(recovered.result.stopReason, "stop", recovered.result.errorMessage);
  assert.deepEqual(recovered.result.content, [{ type: "text", text: "ok" }]);
  assert.equal(recovered.startEvents, 1, "the replay never announces a second start");

  const twice = await streamWith([truncated("a"), truncated("b")]);
  assert.equal(twice.calls, 2, "a second break is terminal, not replayed again");
  assert.equal(twice.result.stopReason, "error");
  assert.match(twice.result.errorMessage ?? "", /terminated before completion/);

  const errorFrame = await streamWith([
    'data: {"error":{"code":503,"message":"No capacity available"}}\n\n',
    complete("never"),
  ]);
  assert.equal(errorFrame.calls, 1, "an explicit upstream error frame is not replayed");
  assert.match(errorFrame.result.errorMessage ?? "", /503|capacity/i);

  clearCapacityRouteCache();
  const controller = new AbortController();
  let abortCalls = 0;
  globalThis.fetch = (async () => {
    abortCalls += 1;
    controller.abort();
    return new Response(truncated("cut"));
  }) as typeof fetch;
  const abortedStream = streamAntigravity(
    model,
    { messages: [] },
    { ...options, signal: controller.signal },
  );
  for await (const _event of abortedStream) {
    // Drain until the stream ends.
  }
  const aborted = await abortedStream.result();
  assert.equal(abortCalls, 1, "caller cancellation is not replayed");
  assert.equal(aborted.stopReason, "aborted");
} finally {
  globalThis.fetch = savedFetch;
  clearCapacityRouteCache();
  if (savedPrewarm === undefined) delete process.env.ANTIGRAVITY_NO_PREWARM;
  else process.env.ANTIGRAVITY_NO_PREWARM = savedPrewarm;
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(isolatedHome, { recursive: true, force: true });
}

console.log("stream midstream retry: single replay, terminal second break, error frames and abort");
