/**
 * The system instruction must leave in the CLI's section shape: one part, the
 * CLI's 13 tags in the CLI's order, no identifier that only this client's prompt
 * carries, and the guard inside `<final_answer_accuracy>` instead of beside it.
 */
import assert from "node:assert/strict";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import {
  AGY_PROMPT_ORDER,
  AGY_SUBAGENT_PROMPT_ORDER,
  agyPromptShapeEnabled,
  buildAgySystemPrompt,
  renderAgyPrompt,
  splitPromptBlocks,
} from "../src/stream/agy-prompt.js";
import { ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION, buildRequest, convertTools } from "../src/stream/stream.js";

const INPUT = {
  systemPromptText: [
    "You are a coding agent running inside pi. Help users inspect files, run commands, and modify code.",
    "<tools>",
    "Use read to open a file, bash to run commands, ffgrep to search, tmux_run for long jobs,",
    "ask_user_question for decisions, google_search for the web, and todo for task lists.",
    "</tools>",
    "<rules>",
    "Be concise in your responses.",
    "State lives in ~/.pi/agent and .pi/todos.",
    "</rules>",
    "<docs>",
    "Documentation lives in the pi-coding-agent install tree.",
    "</docs>",
    "<available_skills>",
    "alpha: first skill",
    "beta: second skill",
    "</available_skills>",
    "<cwd>",
    "/home/user/project",
    "</cwd>",
    '<project_instructions path="/home/user/project/AGENTS.md">',
    "Answer in Russian.",
    "</project_instructions>",
  ].join("\n"),
  skillBlocks: ["<skill name=\"gamma\">gamma body</skill>"],
  guardInstruction: "CRITICAL: never output preambles.",
  appDataDirectory: "/home/user/.pi/agent",
  artifactDirectory: "/home/user/.pi/agent/artifacts",
  conversationId: "8f14e45f-ceea-467f-a5d4-1a2b3c4d5e6f",
};

const FORBIDDEN = [
  "pi-coding-agent",
  "ffgrep",
  "fffind",
  "tmux_run",
  "tmux_jobs",
  "ask_user_question",
  "google_search",
  "graphify_",
  "web_search",
  "Pi",
  " pi ",
];

function tags(prompt: string): string[] {
  return [...prompt.matchAll(/^<([a-z_]+)>$/gm)].map((match) => match[1]!);
}

function testOrderAndShape(): void {
  const prompt = buildAgySystemPrompt(INPUT);
  const found = tags(prompt);
  assert.ok(found.length > 0, "prompt must carry tagged sections");
  assert.equal(found[0], "identity", "the CLI opens with <identity>");
  assert.equal(found[found.length - 1], "user_information", "the CLI closes with <user_information>");
  const expected = AGY_PROMPT_ORDER.filter((section) => found.includes(section));
  assert.deepEqual(found, expected, "sections must follow AGY_PROMPT_ORDER, not insertion order");
  assert.ok(
    prompt.startsWith("<identity>\nYou are Antigravity, a powerful agentic AI assistant"),
    "identity must open with the CLI's own self-description",
  );
  assert.ok(prompt.includes("You are working with a USER to solve their task."));
}

function testForbiddenIdentifiers(): void {
  const prompt = buildAgySystemPrompt(INPUT);
  for (const needle of FORBIDDEN) {
    assert.ok(
      !prompt.includes(needle),
      `prompt must not contain the client-only identifier ${JSON.stringify(needle)}`,
    );
  }
  // The agy names the declarations offer must be the ones the prose names.
  for (const name of ["read_file", "run_command", "search_web", "manage_task"]) {
    assert.ok(prompt.includes(name), `prompt must name the agy tool ${name}`);
  }
}

function testGuardPlacement(): void {
  const prompt = buildAgySystemPrompt(INPUT);
  const guard = prompt.indexOf("CRITICAL: never output preambles.");
  const section = prompt.indexOf("<final_answer_accuracy>");
  const end = prompt.indexOf("</final_answer_accuracy>");
  assert.ok(section >= 0, "the guard must have a section");
  assert.ok(guard > section && guard < end, "the guard text must sit inside <final_answer_accuracy>");
  assert.equal(
    prompt.split("CRITICAL: never output preambles.").length,
    2,
    "the guard must appear exactly once",
  );
}

function testUserInformation(): void {
  const prompt = buildAgySystemPrompt(INPUT);
  assert.ok(prompt.includes("App Data Directory: /home/user/.pi/agent"));
  assert.ok(prompt.includes("Conversation ID: 8f14e45f-ceea-467f-a5d4-1a2b3c4d5e6f"));
  assert.ok(prompt.includes("Artifact Directory Path: /home/user/.pi/agent/artifacts"));
  assert.ok(prompt.includes("/home/user/project"), "the working directory must survive");
  assert.ok(prompt.includes("Answer in Russian."), "project instructions must reach the model");
}

function testEmptySkillCatalogue(): void {
  const prompt = buildAgySystemPrompt({
    ...INPUT,
    systemPromptText: "<rules>\nBe concise.\n</rules>",
    skillBlocks: [],
  });
  assert.ok(prompt.startsWith("<identity>"));
  assert.ok(prompt.endsWith("</user_information>"));
  assert.ok(!prompt.includes("<skills>"), "an empty catalogue must not emit an empty section");
}

function testPathsAndNestedCatalogue(): void {
  // A path is not a product mention: renaming inside `~/.pi/agent` would break it.
  const prompt = buildAgySystemPrompt({
    ...INPUT,
    systemPromptText: [
      "<rules>",
      "State lives in ~/.pi/agent and .pi/todos.",
      "</rules>",
      "<skills>",
      "<available_skills>",
      "  <skill><name>alpha</name></skill>",
      "</available_skills>",
      "</skills>",
    ].join("\n"),
  });
  assert.ok(prompt.includes("~/.pi/agent"), "a home-relative path must survive verbatim");
  assert.ok(prompt.includes(".pi/todos"), "a dotted path must survive verbatim");
  assert.deepEqual(
    tags(prompt),
    [...AGY_PROMPT_ORDER],
    "a nested catalogue wrapper must not read as a second section",
  );
}

function testRendererSkipsEmptySections(): void {
  const rendered = renderAgyPrompt({ identity: "a", user_information: "b" });
  assert.equal(rendered, "<identity>\na\n</identity>\n\n<user_information>\nb\n</user_information>");
}

function testBlockSplitKeepsAttributes(): void {
  const { preamble, blocks } = splitPromptBlocks(
    'preamble line\n<a>\nbody a\n</a>\n<project_instructions path="/x">\ninstructions\n</project_instructions>',
  );
  assert.equal(preamble, "preamble line");
  assert.deepEqual(
    blocks.map((block) => block.tag),
    ["a", "project_instructions"],
  );
  assert.equal(blocks[1]!.body, "instructions");
}

function withShapeEnv(value: string | undefined, body: () => void): void {
  const saved = process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE;
  if (value === undefined) delete process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE;
  else process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE = value;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE;
    else process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE = saved;
  }
}

function testEscapeHatch(): void {
  for (const value of ["off", "0", "false", "no"]) {
    withShapeEnv(value, () => assert.equal(agyPromptShapeEnabled(), false, `${value} disables`));
  }
  withShapeEnv(undefined, () => assert.equal(agyPromptShapeEnabled(), true, "unset keeps it"));
  withShapeEnv("1", () => assert.equal(agyPromptShapeEnabled(), true));
}

function withFacadeEnv(value: string | undefined, body: () => void): void {
  const saved = process.env.ANTIGRAVITY_TOOL_FACADE;
  if (value === undefined) delete process.env.ANTIGRAVITY_TOOL_FACADE;
  else process.env.ANTIGRAVITY_TOOL_FACADE = value;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.ANTIGRAVITY_TOOL_FACADE;
    else process.env.ANTIGRAVITY_TOOL_FACADE = saved;
  }
}

function declaredLines(prompt: string): string[] {
  return [...prompt.matchAll(/^- ([a-z_]+): /gm)].map((match) => match[1]!);
}

/**
 * A tool with no declaration of its own is reachable only through the carrier, so the
 * prompt has to name it and give the carrier call its shape; the declared set and the
 * section list must not move an inch because of it.
 */
function testCarrierParagraph(): void {
  const shadowed = ["wiki_recall", "propose_goal_draft"];
  const prompt = buildAgySystemPrompt({ ...INPUT, shadowedToolNames: shadowed });
  assert.deepEqual(tags(prompt), [...AGY_PROMPT_ORDER], "the carrier must not add a section");
  assert.ok(prompt.includes("call_mcp_tool"), "the carrier call must be named");
  assert.ok(prompt.includes('ServerName` set to `"pi"'), "and carry the pi server name");
  assert.ok(prompt.includes("`ToolName`") && prompt.includes("`Arguments`"));
  for (const name of shadowed) {
    assert.ok(prompt.includes(`- ${name}`), `the shadowed tool ${name} must be listed`);
  }
  assert.ok(
    prompt.indexOf("- propose_goal_draft") < prompt.indexOf("- wiki_recall"),
    "the list is alphabetical so a diff of it is a diff of names",
  );
  assert.deepEqual(
    declaredLines(prompt),
    declaredLines(buildAgySystemPrompt(INPUT)),
    "declaring prose must survive the paragraph unchanged",
  );

  const plain = buildAgySystemPrompt(INPUT);
  assert.ok(!plain.includes("ServerName"), "no shadowed tool, no carrier paragraph");

  withFacadeEnv("0", () => {
    const off = buildAgySystemPrompt({ ...INPUT, shadowedToolNames: shadowed });
    assert.ok(!off.includes("ServerName"), "the facade off means Pi's own names are forwarded");
  });
}

/** The same contract as the wire sees it: buildRequest derives the list from the mask. */
function testCarrierOnTheWire(): void {
  // SAFETY: buildRequest reads only id, api, provider, and maxTokens off the model.
  const model = {
    id: "gemini-4-hydrogen-medium",
    name: "Gemini 4 Hydrogen Medium",
    api: "antigravity",
    provider: "antigravity",
    baseUrl: "https://cloudcode-pa.googleapis.com",
    maxTokens: 8192,
  } as unknown as Model<Api>;
  const build = (toolNames: string[]): string => {
    // SAFETY: buildRequest reads systemPrompt, messages, and tools off the context.
    const context = {
      systemPrompt: INPUT.systemPromptText,
      messages: [{ role: "user", content: "hello", timestamp: 0 }],
      tools: toolNames.map((name) => ({ name, description: name, parameters: {} })),
    } as unknown as Context;
    const parts = buildRequest(model, context, "test-project", {}, "gemini-4-hydrogen-medium")
      .request.systemInstruction?.parts;
    return parts?.[0] && "text" in parts[0] ? parts[0].text : "";
  };

  const shadowed = build(["read", "bash", "propose_goal_draft"]);
  assert.ok(shadowed.includes("- propose_goal_draft"), "an unmasked Pi tool must be named");
  assert.ok(!/^- read$/m.test(shadowed), "a masked tool travels under its agy name instead");
  assert.ok(!/^- bash$/m.test(shadowed));

  const covered = build(["read", "bash"]);
  assert.ok(!covered.includes("ServerName"), "a fully covered request carries no paragraph");

  withFacadeEnv("0", () => {
    assert.ok(!build(["read", "propose_goal_draft"]).includes("ServerName"));
  });
}

/**
 * The contract the wire sees: `buildRequest` emits one part in the agy shape, the
 * guard inside its own section, and the escape hatch restores the old two parts.
 */
function testRequestIntegration(): void {
  // SAFETY: buildRequest reads only id, api, provider, and maxTokens off the model.
  const model = {
    id: "gemini-4-hydrogen-medium",
    name: "Gemini 4 Hydrogen Medium",
    api: "antigravity",
    provider: "antigravity",
    baseUrl: "https://cloudcode-pa.googleapis.com",
    maxTokens: 8192,
  } as unknown as Model<Api>;
  // SAFETY: buildRequest reads systemPrompt and messages off the context.
  const context = {
    systemPrompt: INPUT.systemPromptText,
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
  } as unknown as Context;

  withShapeEnv(undefined, () => {
    const built = buildRequest(model, context, "test-project", {}, "gemini-4-hydrogen-medium");
    const parts = built.request.systemInstruction?.parts ?? [];
    assert.equal(parts.length, 1, "agy sends one part; the shaped client must too");
    const text = parts[0] && "text" in parts[0] ? parts[0].text : "";
    assert.deepEqual(tags(text), AGY_PROMPT_ORDER.slice(0, tags(text).length));
    const guard = text.indexOf(ANTIGRAVITY_NO_PREAMBLE_INSTRUCTION.slice(0, 40));
    const start = text.indexOf("<final_answer_accuracy>");
    const end = text.indexOf("</final_answer_accuracy>");
    assert.ok(guard > start && guard < end, "the guard must ride inside its section on the wire");
    assert.ok(!text.includes("pi-coding-agent"));
  });

  withShapeEnv("0", () => {
    const built = buildRequest(model, context, "test-project", {}, "gemini-4-hydrogen-medium");
    const parts = built.request.systemInstruction?.parts ?? [];
    assert.equal(parts.length, 2, "the escape hatch keeps the legacy prompt-plus-guard pair");
  });
}

/**
 * A child process carries `PI_SUBAGENT_CHILD=1`. A child request captured from a
 * real `invoke_subagent` turn carries the parent's thirteen sections in the parent's
 * order, with the parent's `<identity>`, plus one trailing `<subagent_reminder>`; only
 * the reminder text differs. The child profile is asserted against that capture.
 */
function withSubagentEnv<T>(body: () => T): T {
  const saved = process.env.PI_SUBAGENT_CHILD;
  process.env.PI_SUBAGENT_CHILD = "1";
  try {
    return body();
  } finally {
    if (saved === undefined) delete process.env.PI_SUBAGENT_CHILD;
    else process.env.PI_SUBAGENT_CHILD = saved;
  }
}

function testSubagentPromptShape(): void {
  const prompt = withSubagentEnv(() => buildAgySystemPrompt(INPUT));
  assert.deepEqual(tags(prompt), [...AGY_SUBAGENT_PROMPT_ORDER]);
  assert.equal(tags(prompt)[0], "identity", "a child turn keeps the parent's opening section");
  assert.equal(
    tags(prompt)[tags(prompt).length - 1],
    "subagent_reminder",
    "and adds the reminder after <user_information>",
  );
  assert.ok(
    prompt.startsWith("<identity>\nYou are Antigravity, a powerful agentic AI assistant"),
    "the child identity is the parent identity, as captured",
  );
  assert.ok(
    prompt.includes("Use read to open a file"),
    "Pi's tool contract stays in <identity> for a child too",
  );
  assert.ok(prompt.includes("App Data Directory: /home/user/.pi/agent"));
  const reminder = prompt.indexOf("running as a subagent");
  assert.ok(reminder > prompt.indexOf("<subagent_reminder>"), "the reminder must be a real body");
}

function testSubagentDeclarations(): void {
  const built = (): string[] =>
    convertTools([{ name: "read", description: "r", parameters: {} } as never])?.[0]?.functionDeclarations.map(
      (declaration) => declaration.name,
    ) ?? [];
  const parent = built();
  const child = withSubagentEnv(built);
  // The capture of a real `invoke_subagent` turn declares the parent's fifteen tools
  // in the parent's order; only the system instruction gains a reminder.
  assert.deepEqual(child, parent, "a child turn declares the parent tool set, unmodified");
}

testOrderAndShape();
testForbiddenIdentifiers();
testGuardPlacement();
testUserInformation();
testEmptySkillCatalogue();
testRendererSkipsEmptySections();
testPathsAndNestedCatalogue();
testBlockSplitKeepsAttributes();
testEscapeHatch();
testCarrierParagraph();
testCarrierOnTheWire();
testRequestIntegration();
testSubagentPromptShape();
testSubagentDeclarations();

const sample = buildAgySystemPrompt(INPUT);
console.log(`agy-prompt: ${tags(sample).length} sections, ${sample.length} chars`);
console.log(`sections: ${tags(sample).join(", ")}`);
console.log("test-agy-prompt: all assertions passed");
