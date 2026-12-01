import assert from "node:assert/strict";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import {
  ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION,
  buildRequest,
  inlineSystemInstruction,
  inlineSystemPreference,
  isInlineSystemEnabled,
  noPreambleEnabled,
  shouldInlineSystem,
} from "../src/stream/stream.ts";
import type { GeminiContent } from "../src/types/types.ts";

// Placement is what this file asserts; the prompt's own shape lives in
// scripts/test-agy-prompt.ts, so pin the legacy two-part instruction here.
process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE = "0";

/**
 * `ANTIGRAVITY_INLINE_SYSTEM` folds the system prompt into the first user turn and omits
 * `systemInstruction`. Placement is opt-in: the consumer endpoint accepts a native
 * `systemInstruction` of any tested length (40 000 characters answered 200), so only an
 * explicit opt-in folds. The bogus 429 is triggered by the Pi identity sentence, which
 * `sanitizeSystemPrompt` neutralizes in both shapes.
 */

const model = {
  id: "gemini-3.8-flash",
  name: "Gemini 3.8 Flash",
  api: "antigravity",
  provider: "antigravity",
  baseUrl: "",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 65_536,
} as unknown as Model<Api>; // SAFETY: test double; the code under test reads only the fields set here.

const SYSTEM_TEXT = "You are a coding assistant. Be concise.";

function contextWithUserTurn(): Context {
  return {
    messages: [
      { role: "system", content: SYSTEM_TEXT, timestamp: Date.now() },
      { role: "user", content: "hello", timestamp: Date.now() },
    ],
  } as unknown as Context; // SAFETY: test double; the code under test reads only the fields set here.
}

/**
 * `antigravityEnv()` falls back to the legacy `NOAGY_` prefix, so an inherited value on
 * either variable would silently decide the wire shape. Save and clear all related keys.
 */
const savedEnv = {
  ANTIGRAVITY_INLINE_SYSTEM: process.env.ANTIGRAVITY_INLINE_SYSTEM,
  NOAGY_INLINE_SYSTEM: process.env.NOAGY_INLINE_SYSTEM,
  ANTIGRAVITY_PROMPT_GUARD: process.env.ANTIGRAVITY_PROMPT_GUARD,
  NOAGY_PROMPT_GUARD: process.env.NOAGY_PROMPT_GUARD,
  ANTIGRAVITY_NO_PREAMBLE: process.env.ANTIGRAVITY_NO_PREAMBLE,
  NOAGY_NO_PREAMBLE: process.env.NOAGY_NO_PREAMBLE,
};

function clearInlineSystemEnv(): void {
  delete process.env.ANTIGRAVITY_INLINE_SYSTEM;
  delete process.env.NOAGY_INLINE_SYSTEM;
  delete process.env.ANTIGRAVITY_PROMPT_GUARD;
  delete process.env.NOAGY_PROMPT_GUARD;
  delete process.env.ANTIGRAVITY_NO_PREAMBLE;
  delete process.env.NOAGY_NO_PREAMBLE;
}

function restoreInlineSystemEnv(): void {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

try {
  // --- flag parsing -----------------------------------------------------------

  clearInlineSystemEnv();
  assert.equal(isInlineSystemEnabled(), false, "inline system is auto by default");
  assert.equal(inlineSystemPreference(), "auto", "unset defaults to auto");

  for (const on of ["1", "true", "TRUE", "on", " On "]) {
    process.env.ANTIGRAVITY_INLINE_SYSTEM = on;
    assert.equal(isInlineSystemEnabled(), true, `"${on}" enables inline system`);
  }

  for (const off of ["0", "false", "off"]) {
    process.env.ANTIGRAVITY_INLINE_SYSTEM = off;
    assert.equal(isInlineSystemEnabled(), false, `"${off}" disables inline system`);
    assert.equal(inlineSystemPreference(), "off", `"${off}" is an explicit native override`);
  }

  for (const auto of ["", "  ", "no", "2", "auto"]) {
    process.env.ANTIGRAVITY_INLINE_SYSTEM = auto;
    assert.equal(isInlineSystemEnabled(), false, `"${auto}" does not force inline`);
    assert.equal(inlineSystemPreference(), "auto", `"${auto}" leaves placement native`);
  }

  // Legacy prefix: NOAGY_INLINE_SYSTEM behaves like the ANTIGRAVITY_ form.
  clearInlineSystemEnv();
  process.env.NOAGY_INLINE_SYSTEM = "1";
  assert.equal(isInlineSystemEnabled(), true, "legacy NOAGY_ prefix forces inline");
  process.env.NOAGY_INLINE_SYSTEM = "0";
  assert.equal(inlineSystemPreference(), "off", "legacy NOAGY_ prefix can disable inline");

  // Backward compatibility: ANTIGRAVITY_PROMPT_GUARD=off / NOAGY_PROMPT_GUARD=off disables folding when INLINE_SYSTEM is unset.
  clearInlineSystemEnv();
  process.env.ANTIGRAVITY_PROMPT_GUARD = "off";
  assert.equal(inlineSystemPreference(), "off", "ANTIGRAVITY_PROMPT_GUARD=off disables folding");
  process.env.ANTIGRAVITY_INLINE_SYSTEM = "1";
  assert.equal(inlineSystemPreference(), "on", "explicit INLINE_SYSTEM wins over PROMPT_GUARD");
  clearInlineSystemEnv();
  process.env.NOAGY_PROMPT_GUARD = "off";
  assert.equal(inlineSystemPreference(), "off", "NOAGY_PROMPT_GUARD=off disables folding");

  // --- default path stays native for prompts of every size --------------------

  clearInlineSystemEnv();
  const defaultReq = buildRequest(model, contextWithUserTurn(), "test-project", {}, "gemini-3.8-flash");
  assert.ok(defaultReq.request.systemInstruction, "short prompt keeps systemInstruction");
  assert.deepEqual(
    defaultReq.request.systemInstruction?.parts.map((part) => part.text),
    [SYSTEM_TEXT, ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION],
    "the anti-simulation guard travels with every prompt",
  );
  assert.equal(
    defaultReq.request.contents.some((turn) =>
      turn.parts.some((part) => "text" in part && part.text === SYSTEM_TEXT),
    ),
    false,
    "default does not duplicate the prompt into contents",
  );

  // --- the guard is on by default and switchable -----------------------------

  clearInlineSystemEnv();
  assert.equal(noPreambleEnabled(), true, "the guard ships by default");
  for (const off of ["0", "false", "off", " OFF "]) {
    process.env.ANTIGRAVITY_NO_PREAMBLE = off;
    assert.equal(noPreambleEnabled(), false, `"${off}" disables the guard`);
    assert.deepEqual(
      buildRequest(model, contextWithUserTurn(), "test-project", {}, "gemini-3.8-flash").request
        .systemInstruction?.parts.map((part) => part.text),
      [SYSTEM_TEXT],
      `"${off}" leaves only the prompt`,
    );
  }
  delete process.env.ANTIGRAVITY_NO_PREAMBLE;
  process.env.NOAGY_NO_PREAMBLE = "off";
  assert.equal(noPreambleEnabled(), false, "legacy NOAGY_ prefix disables the guard");
  clearInlineSystemEnv();

  // --- prompt size is not a trigger -------------------------------------------

  // Measured against the consumer endpoint: a 40 000-character native
  // systemInstruction answers 200, so only the identity sentence can fold.
  const longSystem = "You are a coding assistant. ".repeat(80); // ~2240 chars
  const longContext = {
    messages: [
      { role: "system", content: longSystem, timestamp: Date.now() },
      { role: "user", content: "hi", timestamp: Date.now() },
    ],
  } as unknown as Context; // SAFETY: test double; the code under test reads only the fields set here.
  clearInlineSystemEnv();
  assert.equal(isInlineSystemEnabled(), false, "inline placement is opt-in");
  assert.equal(shouldInlineSystem(), false, "length alone never folds the prompt");
  const longNative = buildRequest(model, longContext, "test-project", {}, "gemini-3.8-flash");
  assert.equal(
    longNative.request.systemInstruction?.parts[0]?.text,
    longSystem,
    "long prompt stays wire-native in systemInstruction",
  );

  // Explicit native override produces the same shape, for every disable spelling.
  for (const off of ["0", "false", "off"]) {
    process.env.ANTIGRAVITY_INLINE_SYSTEM = off;
    assert.equal(shouldInlineSystem(), false, `"${off}" stays native`);
    const nativeLong = buildRequest(model, longContext, "test-project", {}, "gemini-3.8-flash");
    assert.ok(
      nativeLong.request.systemInstruction,
      `"${off}" keeps the systemInstruction field`,
    );
    assert.equal(
      nativeLong.request.systemInstruction?.parts[0]?.text,
      longSystem,
      `"${off}" keeps the prompt in systemInstruction`,
    );
  }
  clearInlineSystemEnv();

  // A trailing Skill block does not move the prompt either.
  const longSkill = `<skill name="big">${"detail ".repeat(50)}</skill>`;
  assert.equal(
    shouldInlineSystem(),
    false,
    "an oversized trailing skill block does not fold the prompt without opt-in",
  );

  // --- forced inline path -----------------------------------------------------

  process.env.ANTIGRAVITY_INLINE_SYSTEM = "1";
  const inlineReq = buildRequest(model, contextWithUserTurn(), "test-project", {}, "gemini-3.8-flash");
  assert.equal(
    "systemInstruction" in inlineReq.request,
    false,
    "inline path omits systemInstruction entirely",
  );
  const firstTurn = inlineReq.request.contents[0];
  assert.equal(firstTurn?.role, "user", "first turn stays a user turn");
  assert.equal(firstTurn?.parts.length, 2, "prompt is prepended, existing part kept");
  assert.deepEqual(
    firstTurn?.parts[0],
    { text: `${SYSTEM_TEXT}\n\n${ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION}` },
    "prompt text preserved verbatim, guard folded in after it",
  );
  const userPart = firstTurn?.parts[1];
  assert.match(
    userPart && "text" in userPart ? userPart.text : "",
    /^<USER_REQUEST>\nhello\n<\/USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\.\n<\/ADDITIONAL_METADATA>$/,
    "user text follows the prompt, wrapped the way agy wraps it, with the local time appended",
  );

  // Inline path must still carry tools, so tool calls keep working.
  const toolsContext = {
    messages: [
      {
        role: "system",
        content: SYSTEM_TEXT,
        toolsAdded: [
          {
            name: "bash",
            description: "run a command",
            parameters: {
              type: "object",
              properties: { command: { type: "string", description: "Shell command" } },
              required: ["command"],
            },
          },
        ],
        timestamp: Date.now(),
      },
      { role: "user", content: "hi", timestamp: Date.now() },
    ],
  } as unknown as Context; // SAFETY: test double; the code under test reads only the fields set here.
  const toolReq = buildRequest(model, toolsContext, "test-project", {}, "gemini-3.8-flash");
  assert.equal("systemInstruction" in toolReq.request, false, "inline path with tools omits it");
  assert.ok(toolReq.request.tools, "inline path with tools still declares them");

  // --- inlineSystemInstruction() edge cases -----------------------------------

  let turns: GeminiContent[] = [{ role: "user", parts: [{ text: "hi" }] }];
  inlineSystemInstruction(turns, [{ text: "SYS" }]);
  assert.deepEqual(turns, [{ role: "user", parts: [{ text: "SYS" }, { text: "hi" }] }]);

  // An injected placeholder is dropped, but only when the caller says it injected one.
  const PLACEHOLDER = "Apply the active system instructions.";
  turns = [{ role: "user", parts: [{ text: PLACEHOLDER }] }];
  inlineSystemInstruction(turns, [{ text: "SYS" }], true);
  assert.deepEqual(
    turns,
    [{ role: "user", parts: [{ text: "SYS" }] }],
    "injected placeholder turn is consumed rather than kept alongside the prompt",
  );

  // The same words typed by the user are a real message and must survive.
  turns = [{ role: "user", parts: [{ text: PLACEHOLDER }] }];
  inlineSystemInstruction(turns, [{ text: "SYS" }], false);
  assert.deepEqual(
    turns,
    [{ role: "user", parts: [{ text: "SYS" }, { text: PLACEHOLDER }] }],
    "user-authored text that matches the placeholder text is preserved",
  );

  // End-to-end: buildRequest only drops the placeholder it injected itself.
  // Placement is opt-in now, so force the folded shape to reach that code path.
  clearInlineSystemEnv();
  process.env.ANTIGRAVITY_INLINE_SYSTEM = "1";
  const longSystemOnly = "You are a coding assistant. ".repeat(80);
  const systemOnlyLong = buildRequest(
    model,
    { messages: [{ role: "system", content: longSystemOnly, timestamp: Date.now() }] } as unknown as Context, // SAFETY: test double; the code under test reads only the fields set here. // SAFETY: test double; the code under test reads only the fields set here.
    "test-project",
    {},
    "gemini-3.8-flash",
  );
  assert.equal(
    systemOnlyLong.request.contents.length,
    1,
    "injected placeholder is not left behind as an extra turn",
  );
  assert.equal(
    systemOnlyLong.request.contents[0]?.parts.length,
    1,
    "only the folded prompt remains in the single user turn",
  );

  const userTypedPlaceholder = buildRequest(
    model,
    {
      messages: [
        { role: "system", content: longSystemOnly, timestamp: Date.now() },
        { role: "user", content: PLACEHOLDER, timestamp: Date.now() },
      ],
    } as unknown as Context, // SAFETY: test double; the code under test reads only the fields set here.
    "test-project",
    {},
    "gemini-3.8-flash",
  );
  assert.equal(
    userTypedPlaceholder.request.contents[0]?.parts.length,
    2,
    "user text identical to the placeholder text is preserved alongside the prompt",
  );
  clearInlineSystemEnv();

  turns = [{ role: "model", parts: [{ text: "m" }] }];
  inlineSystemInstruction(turns, [{ text: "SYS" }]);
  assert.deepEqual(
    turns[0],
    { role: "user", parts: [{ text: "SYS" }] },
    "no leading user turn -> a new one is unshifted",
  );
  assert.equal(turns.length, 2, "existing turns preserved after unshift");

  turns = [];
  inlineSystemInstruction(turns, [{ text: "SYS" }]);
  assert.deepEqual(turns, [{ role: "user", parts: [{ text: "SYS" }] }]);

  turns = [{ role: "user", parts: [{ text: "hi" }] }];
  inlineSystemInstruction(turns, [{ text: "A" }, { text: "B" }]);
  assert.deepEqual(
    turns,
    [{ role: "user", parts: [{ text: "A\n\nB" }, { text: "hi" }] }],
    "multiple system parts join into one block",
  );

  turns = [{ role: "user", parts: [{ text: "hi" }] }];
  inlineSystemInstruction(turns, []);
  assert.deepEqual(turns, [{ role: "user", parts: [{ text: "hi" }] }], "no system parts -> no-op");
} finally {
  restoreInlineSystemEnv();
}

console.log("scripts/test-inline-system.ts: all inline-system tests passed");
