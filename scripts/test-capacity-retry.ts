import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION,
  capacityAttemptLimit,
  clearCapacityRouteCache,
  capacityBackoffSchedule,
  isCapacityFailure,
  isGenericResourceExhausted,
  streamAntigravity,
} from "../src/stream/stream.js";
import { ANTIGRAVITY_MODELS } from "../src/models/index.js";

// Retry and capacity mechanics with a long prompt; the prompt's own shape is
// covered by scripts/test-agy-prompt.ts, so keep this file on the legacy pair.
process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE = "0";

const isolatedHome = mkdtempSync(join(tmpdir(), "antigravity-capacity-test-"));
const savedFetch = globalThis.fetch;
const savedEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  ANTIGRAVITY_NO_PREWARM: process.env.ANTIGRAVITY_NO_PREWARM,
  ANTIGRAVITY_INLINE_SYSTEM: process.env.ANTIGRAVITY_INLINE_SYSTEM,
  NOAGY_INLINE_SYSTEM: process.env.NOAGY_INLINE_SYSTEM,
  ANTIGRAVITY_PROMPT_GUARD: process.env.ANTIGRAVITY_PROMPT_GUARD,
  NOAGY_PROMPT_GUARD: process.env.NOAGY_PROMPT_GUARD,
  ANTIGRAVITY_CAPACITY_BACKOFF_MS: process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS,
  NOAGY_CAPACITY_BACKOFF_MS: process.env.NOAGY_CAPACITY_BACKOFF_MS,
  ANTIGRAVITY_CAPACITY_ATTEMPTS: process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS,
  NOAGY_CAPACITY_ATTEMPTS: process.env.NOAGY_CAPACITY_ATTEMPTS,
  ANTIGRAVITY_ACCOUNT_FAILOVER: process.env.ANTIGRAVITY_ACCOUNT_FAILOVER,
  NOAGY_ACCOUNT_FAILOVER: process.env.NOAGY_ACCOUNT_FAILOVER,
  ANTIGRAVITY_BASE_URL: process.env.ANTIGRAVITY_BASE_URL,
  NOAGY_BASE_URL: process.env.NOAGY_BASE_URL,
  ANTIGRAVITY_RUNTIME_MODEL: process.env.ANTIGRAVITY_RUNTIME_MODEL,
  NOAGY_RUNTIME_MODEL: process.env.NOAGY_RUNTIME_MODEL,
};
process.env.HOME = isolatedHome;
process.env.USERPROFILE = isolatedHome;
// Pi exports PI_CODING_AGENT_DIR, and accounts.ts prefers it over HOME. Without this
// the real account store leaks in and the quota-wall failover makes extra requests.
process.env.PI_CODING_AGENT_DIR = isolatedHome;
process.env.ANTIGRAVITY_NO_PREWARM = "1";
delete process.env.NOAGY_CAPACITY_BACKOFF_MS;
delete process.env.NOAGY_CAPACITY_ATTEMPTS;
delete process.env.ANTIGRAVITY_ACCOUNT_FAILOVER;
delete process.env.NOAGY_ACCOUNT_FAILOVER;
delete process.env.ANTIGRAVITY_BASE_URL;
delete process.env.NOAGY_BASE_URL;
delete process.env.ANTIGRAVITY_RUNTIME_MODEL;
delete process.env.NOAGY_RUNTIME_MODEL;

const model = {
  ...ANTIGRAVITY_MODELS.find((m) => m.id === "gemini-3.8-flash")!,
  api: "antigravity",
  provider: "antigravity",
} as Model<Api>;
const options = {
  apiKey: JSON.stringify({ token: "test", projectId: "test-project" }),
  sessionId: "capacity-retry-test",
  reasoning: "high" as const,
};
const GENERIC_429 =
  '{"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}';
const OK_STREAM =
  'data: {"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}}\n\ndata: [DONE]\n\n';
const EMPTY_STREAM =
  'data: {"response":{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}}\n\ndata: [DONE]\n\n';

function restoreEnv(): void {
  globalThis.fetch = savedFetch;
  clearCapacityRouteCache();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(isolatedHome, { recursive: true, force: true });
}

try {
  // Classification: only load-shaped refusals belong to the capacity ladder.
  assert.equal(isCapacityFailure(429, "Resource has been exhausted (e.g. check quota)."), true);
  assert.equal(
    isCapacityFailure(503, '{"error":{"code":503,"message":"No capacity available for model x"}}'),
    true,
  );
  assert.equal(isCapacityFailure(429, "Individual quota reached. Resets in 2h"), false);
  assert.equal(isCapacityFailure(429, "Quota exceeded. Resets in 2h"), false);
  assert.equal(isCapacityFailure(429, "Rate limit exceeded, too many requests"), false);
  assert.equal(isCapacityFailure(400, "Resource has been exhausted"), false);
  assert.equal(isCapacityFailure(undefined, "Resource has been exhausted"), false);
  // agy retries a bare 500; the other terminal statuses keep their own behaviour.
  assert.equal(isCapacityFailure(500, ""), true);
  assert.equal(isCapacityFailure(500, '{"error":{"code":500,"message":"Internal error"}}'), true);
  // A 500 that names its own cause is this request being rejected, not load.
  assert.equal(
    isCapacityFailure(500, '{"error":{"code":500,"message":"Invalid argument: unknown model"}}'),
    false,
  );

  // The ladder starts where the captured CLI waits: four seconds, then longer steps.
  delete process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS;
  assert.deepEqual(capacityBackoffSchedule(), [4_000, 8_000, 15_000, 25_000, 40_000]);

  // Ladder configuration is read per request, so tests and operators can shorten it.
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "5,5";
  delete process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS;
  assert.equal(capacityAttemptLimit(), 3);
  process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS = "2";
  assert.equal(capacityAttemptLimit(), 2);
  delete process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS;
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "not-a-number";
  assert.equal(capacityAttemptLimit(), 6, "invalid override falls back to the default ladder");
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "5";

  delete process.env.ANTIGRAVITY_INLINE_SYSTEM;
  delete process.env.NOAGY_INLINE_SYSTEM;
  delete process.env.ANTIGRAVITY_PROMPT_GUARD;
  delete process.env.NOAGY_PROMPT_GUARD;
  const prompt = "Follow these project instructions. ".repeat(30);
  const requests: Array<{ model: string; request: { systemInstruction?: unknown; contents: unknown[] } }> = [];
  globalThis.fetch = (async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    requests.push(payload);
    return payload.request.systemInstruction
      ? new Response(GENERIC_429, { status: 429 })
      : new Response(OK_STREAM);
  }) as typeof fetch;
  const folded = await streamAntigravity(model, { systemPrompt: prompt, messages: [] }, options).result();
  assert.equal(folded.stopReason, "stop", folded.errorMessage);
  // Placement is native at any size, so the generic 429 is what folds the prompt:
  // the endpoint is retried once, then the fold-and-replay runs.
  assert.ok(requests[0]?.request.systemInstruction, "a large prompt starts wire-native");
  assert.equal(requests.length, 3, "compatibility-tier retry, then one fold-and-replay");
  assert.equal(requests.at(-1)?.request.systemInstruction, undefined, "the replay folds the prompt");
  assert.deepEqual(requests.at(-1)?.request.contents, [
    { role: "user", parts: [{ text: `${prompt}\n\n${ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION}` }] },
  ]);

  // A prompt inside the old consumer cap behaved the same way.
  requests.length = 0;
  const shortPrompt = "Follow these project instructions.";
  const replayed = await streamAntigravity(
    model,
    { systemPrompt: shortPrompt, messages: [] },
    options,
  ).result();
  assert.equal(replayed.stopReason, "stop", replayed.errorMessage);
  assert.ok(requests[0]?.request.systemInstruction, "a short prompt starts native");
  assert.equal(
    requests.at(-1)?.request.systemInstruction,
    undefined,
    "a capacity 429 folds the prompt and replays once",
  );

  process.env.ANTIGRAVITY_INLINE_SYSTEM = "off";
  // True outer retry + sibling tiers retried on pass 2:
  // Pass 1 fails every endpoint (2) x every tier + compatibility fallback (4) -> 8 calls.
  // Pass 2 fails high (2 endpoints) and then succeeds on medium, proving both that
  // the outer retry ladder runs AND that sibling tiers are walked again on pass 2.
  clearCapacityRouteCache();
  let calls = 0;
  const modelsSeen: string[] = [];
  let firstPassBody: Record<string, unknown> | undefined;
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    firstPassBody ??= body;
    calls++;
    const reqModel = String(body.model ?? "");
    modelsSeen.push(reqModel);
    // Fail all 8 calls of pass 1 plus the 2 high-tier calls of pass 2; succeed on pass-2 medium.
    if (calls <= 10 || reqModel !== "gemini-3.8-flash-medium") {
      return new Response(GENERIC_429, {
        status: 429,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(OK_STREAM);
  }) as typeof fetch;
  const recovered = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(recovered.stopReason, "stop", recovered.errorMessage);
  assert.ok(calls >= 11, `expected outer retry into pass-2 sibling tier (calls=${calls})`);
  assert.ok(
    modelsSeen.includes("gemini-3.7-flash-high"),
    `expected queued compatibility fallback during pass 1, saw ${JSON.stringify(modelsSeen)}`,
  );
  assert.equal(modelsSeen.at(-1), "gemini-3.8-flash-medium");
  assert.equal(firstPassBody?.requestType, "agent");

  // Caller abort during a long capacity backoff cancels promptly instead of waiting out the timer.
  clearCapacityRouteCache();
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "60000";
  const controller = new AbortController();
  let abortTestCalls = 0;
  globalThis.fetch = (async () => {
    abortTestCalls++;
    if (abortTestCalls === 8) {
      // Trigger abort shortly after pass 1 finishes and enters the 60s sleep.
      setTimeout(() => controller.abort(new Error("user cancelled")), 25);
    }
    return new Response(GENERIC_429, { status: 429 });
  }) as typeof fetch;
  const abortStart = Date.now();
  const aborted = await streamAntigravity(
    model,
    { messages: [] },
    { ...options, signal: controller.signal },
  ).result();
  const abortElapsed = Date.now() - abortStart;
  assert.equal(aborted.stopReason, "aborted");
  assert.ok(abortElapsed < 5_000, `abort during backoff should cancel promptly (took ${abortElapsed}ms)`);

  // Empty-response recovery stays independent of ANTIGRAVITY_CAPACITY_ATTEMPTS=1.
  clearCapacityRouteCache();
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "1";
  process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS = "1";
  let emptyCalls = 0;
  globalThis.fetch = (async () => {
    emptyCalls++;
    return new Response(emptyCalls <= 2 ? EMPTY_STREAM : OK_STREAM);
  }) as typeof fetch;
  const emptyRecovered = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(emptyRecovered.stopReason, "stop", emptyRecovered.errorMessage);
  assert.equal(emptyCalls, 3, "empty responses still retry up to 3 attempts when capacity attempts=1");
  delete process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS;

  // Exhausting the ladder keeps issue #89's terminal wording: the message must not
  // carry the tokens pi uses to retry a possibly retired model.
  clearCapacityRouteCache();
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "1,1";
  globalThis.fetch = (async () =>
    new Response(GENERIC_429, { status: 429 })) as typeof fetch;
  const throttled = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(throttled.stopReason, "error");
  assert.match(throttled.errorMessage ?? "", /unavailable right now/);
  assert.match(throttled.errorMessage ?? "", /Resource has been exhausted/);
  assert.doesNotMatch(throttled.errorMessage ?? "", /\b429\b/);

  // The endpoint walk must keep the refusal that explains the outage: a 503
  // "No capacity available" is not replaced by a later endpoint's generic 429.
  clearCapacityRouteCache();
  process.env.ANTIGRAVITY_CAPACITY_BACKOFF_MS = "1";
  process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS = "2";
  globalThis.fetch = (async (url) =>
    String(url).includes("daily-cloudcode-pa")
      ? new Response(
          '{"error":{"code":503,"message":"No capacity available for model gemini-4-hydrogen-low","status":"UNAVAILABLE"}}',
          { status: 503 },
        )
      : new Response(GENERIC_429, { status: 429 })) as typeof fetch;
  const noCapacity = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(noCapacity.stopReason, "error");
  assert.match(noCapacity.errorMessage ?? "", /no capacity/i);
  assert.doesNotMatch(noCapacity.errorMessage ?? "", /Resource has been exhausted/);
  delete process.env.ANTIGRAVITY_CAPACITY_ATTEMPTS;

  // A hard quota wall still fails immediately: its reset hint is not a capacity blip.
  clearCapacityRouteCache();
  let quotaCalls = 0;
  globalThis.fetch = (async () => {
    quotaCalls++;
    return new Response(
      '{"error":{"code":429,"message":"Individual quota reached. Resets in 2h.","status":"RESOURCE_EXHAUSTED"}}',
      { status: 429 },
    );
  }) as typeof fetch;
  const quotaWall = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(quotaWall.stopReason, "error");
  assert.match(quotaWall.errorMessage ?? "", /Quota reached/);
  assert.ok(quotaCalls <= 2, `a quota wall is not retried across the ladder (calls=${quotaCalls})`);

  // A suspended login is account-scoped: agy reports TOS_VIOLATION as a
  // non-retryable body for one Google account while another login still works.
  // With no other login stored the turn fails once, with the appeal message.
  clearCapacityRouteCache();
  const TOS_403 = JSON.stringify({
    error: {
      code: 403,
      status: "PERMISSION_DENIED",
      message:
        "This account has been disabled for violation of terms of service. To appeal, visit https://support.example/appeal",
      details: [{ reason: "TOS_VIOLATION" }],
    },
  });
  let tosCalls = 0;
  globalThis.fetch = (async () => {
    tosCalls++;
    return new Response(TOS_403, { status: 403, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const suspended = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(suspended.stopReason, "error");
  assert.match(suspended.errorMessage ?? "", /Terms of Service/i);
  assert.equal(tosCalls, 1, "a suspended login with no other stored account is not retried");

  const { rememberAccount } = await import("../src/auth/accounts.ts");
  rememberAccount({
    email: "rescue@example.com",
    access: "access-rescue",
    refresh: "refresh-rescue",
    expires: Date.now() + 10 * 60_000,
    projectId: "rescue-project",
  });

  // Cross-account failover is opt-in: with the flag unset a wall stays on the login
  // that hit it even though another stored login could serve the request.
  clearCapacityRouteCache();
  const offTokens: string[] = [];
  globalThis.fetch = (async (_url, init) => {
    offTokens.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
    return new Response(TOS_403, { status: 403, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const stayedOnSuspended = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(stayedOnSuspended.stopReason, "error");
  assert.match(stayedOnSuspended.errorMessage ?? "", /Terms of Service/i);
  assert.equal(offTokens.length, 1, `failover is off by default (calls=${offTokens.length})`);

  clearCapacityRouteCache();
  const offQuotaTokens: string[] = [];
  globalThis.fetch = (async (_url, init) => {
    offQuotaTokens.push(new Headers(init?.headers as HeadersInit).get("authorization") ?? "");
    return new Response(
      '{"error":{"code":429,"message":"Individual quota reached. Resets in 2h.","status":"RESOURCE_EXHAUSTED"}}',
      { status: 429 },
    );
  }) as typeof fetch;
  const stayedOnQuota = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(stayedOnQuota.stopReason, "error");
  assert.match(stayedOnQuota.errorMessage ?? "", /Quota reached/);
  assert.equal(offQuotaTokens.length, 1, `a quota wall stays put (calls=${offQuotaTokens.length})`);

  process.env.ANTIGRAVITY_ACCOUNT_FAILOVER = "1";
  clearCapacityRouteCache();
  const tokensSeen: string[] = [];
  globalThis.fetch = (async (_url, init) => {
    const auth = new Headers(init?.headers as HeadersInit).get("authorization") ?? "";
    tokensSeen.push(auth);
    return auth.includes("access-rescue")
      ? new Response(OK_STREAM)
      : new Response(TOS_403, { status: 403, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const rescued = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(rescued.stopReason, "stop", rescued.errorMessage);
  assert.ok(tokensSeen.length >= 2, `expected a switch to the stored login (calls=${tokensSeen.length})`);
  assert.ok(
    tokensSeen.at(-1)?.includes("access-rescue"),
    "the retry did not use the other stored login",
  );

  // Once a login carries the suspension mark, the next turn starts on a usable
  // login instead of spending a request on the suspended one.
  const { markTokenSuspended, rememberAccount: rememberSuspended } = await import(
    "../src/auth/accounts.ts"
  );
  rememberSuspended({
    email: "burned@example.com",
    access: "test",
    refresh: "refresh-burned",
    expires: Date.now() + 10 * 60_000,
    projectId: "burned-project",
  });
  markTokenSuspended("test");
  clearCapacityRouteCache();
  const startTokens: string[] = [];
  globalThis.fetch = (async (_url, init) => {
    const auth = new Headers(init?.headers as HeadersInit).get("authorization") ?? "";
    startTokens.push(auth);
    return new Response(OK_STREAM);
  }) as typeof fetch;
  const startedHealthy = await streamAntigravity(model, { messages: [] }, options).result();
  assert.equal(startedHealthy.stopReason, "stop", startedHealthy.errorMessage);
  assert.equal(startTokens.length, 1, `expected a single request (calls=${startTokens.length})`);
  assert.ok(
    startTokens[0]?.includes("access-rescue"),
    "the turn still started on the suspended login",
  );

  assert.equal(isGenericResourceExhausted("Resource has been exhausted (e.g. check quota)."), true);
} finally {
  restoreEnv();
}

console.log("capacity retry ladder, abort handling, empty recovery, and terminal message passed");
