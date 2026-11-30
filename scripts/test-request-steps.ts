import assert from "node:assert/strict";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import { buildRequest, countToolCallSteps } from "../src/stream/stream.ts";
import type { GeminiContent } from "../src/types/types.ts";

/**
 * agy advances its step counter once per content block and once more per extra
 * `functionCall` part inside a turn, so a turn that issues two tools moves the counter
 * twice. Captured from agy 1.5.20: a body with five content blocks, one of them holding
 * two calls, sends `last_step_index: "5"` and `requestId …/6`. Deriving the step from
 * `contents.length` agrees on single-call turns and drifts by one per parallel call,
 * which is what these cases pin down.
 */

const model = {
  id: "gemini-4-hydrogen",
  name: "Gemini 4 Hydrogen",
  api: "antigravity",
  provider: "antigravity",
  baseUrl: "",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 262_144,
} as unknown as Model<Api>; // SAFETY: test double; the code under test reads only the fields set here.

const RUNTIME_MODEL = "gemini-4-hydrogen-medium";

function call(name: string, id: string) {
  return { type: "toolCall" as const, id, name, arguments: {}, thoughtSignature: "abcdabcd" };
}

function assistant(blocks: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    provider: "antigravity",
    model: model.id,
    api: "antigravity-api" as AssistantMessage["api"],
    stopReason: "toolUse",
    timestamp: 2,
    content: blocks,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as unknown as AssistantMessage; // SAFETY: test double; convertMessages reads the fields set here.
}

function toolResult(toolCallId: string) {
  return {
    role: "toolResult" as const,
    toolCallId,
    toolName: "bash",
    isError: false,
    timestamp: 3,
    content: [{ type: "text" as const, text: "done" }],
  };
}

function builtRequest(context: Context) {
  const body = buildRequest(model, context, "<project>", { reasoning: "medium" }, RUNTIME_MODEL);
  const contents = body.request.contents;
  const callsPerTurn = contents.map(
    (turn) => turn.parts.filter((part) => "functionCall" in part).length,
  );
  const extraSteps = callsPerTurn.reduce((sum, calls) => sum + Math.max(0, calls - 1), 0);
  return { body, contents, callsPerTurn, extraSteps };
}

// --- the helper counts what agy counts ---------------------------------------

const textTurn: GeminiContent = { role: "user", parts: [{ text: "hi" }] };
const oneCall: GeminiContent = {
  role: "model" as GeminiContent["role"],
  parts: [{ functionCall: { name: "bash", args: {} } } as GeminiContent["parts"][number]],
};
const twoCalls: GeminiContent = {
  role: "model" as GeminiContent["role"],
  parts: [
    { functionCall: { name: "bash", args: {} } },
    { functionCall: { name: "read", args: {} } },
  ] as GeminiContent["parts"],
};

assert.equal(countToolCallSteps([]), 0, "no contents, no extra steps");
assert.equal(countToolCallSteps([textTurn]), 0, "text turns never add a step");
assert.equal(countToolCallSteps([oneCall]), 0, "one call in a turn is one step");
assert.equal(countToolCallSteps([twoCalls]), 1, "a second call in the same turn adds a step");
assert.equal(countToolCallSteps([twoCalls, oneCall]), 1, "extra steps accumulate across turns");
assert.equal(countToolCallSteps([textTurn, twoCalls, oneCall, textTurn]), 1, "text turns stay free");

// --- a parallel tool turn lands on agy's numbers -----------------------------

const parallel = builtRequest({
  messages: [
    { role: "user", content: "list and count", timestamp: 1 },
    assistant([call("bash", "call-1"), call("read", "call-2")]),
    toolResult("call-1"),
    toolResult("call-2"),
    { role: "user", content: "continue", timestamp: 4 },
  ],
} as unknown as Context); // SAFETY: test double; the code under test reads only the fields set here.

assert.equal(parallel.extraSteps, 1, "the parallel turn reaches the wire as one turn with two calls");
assert.equal(
  parallel.body.request.labels?.last_step_index,
  String(parallel.contents.length - 1 + 1),
  "last_step_index counts the second call of the parallel turn",
);
assert.ok(
  parallel.body.requestId.endsWith(`/${parallel.contents.length + 1}`),
  `requestId step is one past last_step_index, got ${parallel.body.requestId}`,
);

// --- a single-call turn keeps the numbers it always had ----------------------

const serial = builtRequest({
  messages: [
    { role: "user", content: "list", timestamp: 1 },
    assistant([call("bash", "call-1")]),
    toolResult("call-1"),
    { role: "user", content: "continue", timestamp: 4 },
  ],
} as unknown as Context); // SAFETY: test double; the code under test reads only the fields set here.

assert.equal(serial.extraSteps, 0, "one call per turn adds no steps");
assert.equal(
  serial.body.request.labels?.last_step_index,
  String(serial.contents.length - 1),
  "last_step_index stays the last block index when no turn has parallel calls",
);
assert.ok(
  serial.body.requestId.endsWith(`/${serial.contents.length}`),
  `requestId step stays contents.length, got ${serial.body.requestId}`,
);

console.log("test-request-steps: ok");
