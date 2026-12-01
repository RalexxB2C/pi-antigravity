import assert from "node:assert/strict";
import type { Api, AssistantMessage, Context, Model, UserMessage } from "@earendil-works/pi-ai";
import { convertMessages } from "../src/stream/stream.ts";
import { localIsoTimestamp } from "../src/utils/util.ts";
import type { GeminiContent } from "../src/types/types.ts";

/**
 * agy puts the host's local time in a `<ADDITIONAL_METADATA>` block after
 * `</USER_REQUEST>` in the same part, so the model never has to call a tool to
 * answer "what time is it". It is on every real user turn and on none of the
 * tool-result turns, and `<USER_SETTINGS_CHANGE>` is not sent at all: a Pi
 * session has no CLI settings to announce.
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

function user(text: string): UserMessage {
  return { role: "user", content: text, timestamp: 1 } as unknown as UserMessage; // SAFETY: test double.
}

function assistantToolCall(): AssistantMessage {
  return {
    role: "assistant",
    provider: "antigravity",
    model: model.id,
    api: "antigravity-api" as AssistantMessage["api"],
    stopReason: "toolUse",
    timestamp: 2,
    content: [
      { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls" }, thoughtSignature: "abcdabcd" },
    ],
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  } as unknown as AssistantMessage; // SAFETY: test double.
}

function toolResult(): {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: unknown;
  isError: boolean;
  timestamp: number;
} {
  return {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "hello.txt" }],
    isError: false,
    timestamp: 3,
  };
}

function turnText(contents: GeminiContent[], index: number): string {
  const parts = contents[index]?.parts ?? [];
  return parts.map((part) => ("text" in part && part.text ? part.text : "")).join("\n");
}

const context = {
  messages: [user("list the directory"), assistantToolCall(), toolResult(), user("and now the second one")],
} as unknown as Context; // SAFETY: test double; convertMessages reads role/content/stopReason.

const contents = convertMessages(model, context, RUNTIME_MODEL);

// Both real user turns carry the request and the metadata envelope.
for (const index of [0, 2]) {
  const text = turnText(contents, index);
  assert.equal(contents[index]?.role, "user", `turn ${index} is a user turn`);
  assert.ok(text.includes("<USER_REQUEST>\n"), `turn ${index} keeps the request envelope`);
  assert.match(
    text,
    /<\/USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\.\n<\/ADDITIONAL_METADATA>/,
    `turn ${index} carries the local time right after the request`,
  );
  assert.ok(!text.includes("<USER_SETTINGS_CHANGE>"), `turn ${index} sends no settings change`);
}

// The tool-result turn is not the human speaking, so it stays bare.
const toolTurn = contents[1];
assert.ok(toolTurn, "the tool-result turn exists");
const toolText = JSON.stringify(toolTurn);
assert.ok(!toolText.includes("<ADDITIONAL_METADATA>"), "a tool-result turn carries no metadata");
assert.ok(!toolText.includes("<USER_REQUEST>"), "a tool-result turn carries no request envelope");

// One metadata block per turn, in the same part as the request.
const firstParts = contents[0]?.parts ?? [];
assert.equal(firstParts.length, 1, "the time rides in the request's own part");
assert.equal(
  turnText(contents, 0).split("<ADDITIONAL_METADATA>").length - 1,
  1,
  "the metadata block appears once",
);

// The stamp is the host's local time with an explicit offset, not UTC.
const stamp = localIsoTimestamp(new Date(2026, 10, 30, 22, 37, 2));
assert.match(stamp, /^2026-11-30T22:37:02[+-]\d{2}:\d{2}$/, "the stamp is local wall-clock time");

console.log("test-user-envelope: 9 assertions passed");
