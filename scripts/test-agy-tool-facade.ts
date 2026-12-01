/**
 * The agy tool facade: the wire carries agy's own declaration shapes for the twelve names
 * this provider can serve, calls are translated both ways, every Pi tool stays reachable
 * through `call_mcp_tool`, and a name is only declared when its Pi tool is on the request.
 */
import assert from "node:assert/strict";
import {
  AGY_TOOL_NAMES,
  CALL_MCP_TOOL,
  agyNameFor,
  isToolFacadeEnabled,
  servedAgyToolNames,
  toAgyCall,
  toPiCall,
} from "../src/stream/agy-tool-facade.js";
import { AGY_TOOL_DECLARATIONS } from "../src/stream/agy-tool-declarations.js";
import { convertTools } from "../src/stream/stream.js";
import { antigravityRequestEnvelope, orderRequestKeys } from "../src/utils/util.js";

const savedFacade = process.env.ANTIGRAVITY_TOOL_FACADE;
delete process.env.ANTIGRAVITY_TOOL_FACADE;

function fakeTool(name: string, description = `${name} tool`) {
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties: { [name === "bash" ? "command" : "path"]: { type: "string" } },
      required: [name === "bash" ? "command" : "path"],
    },
  };
}

/** The Pi tools a full installation exposes, one per served agy name. */
const FULL_INSTALL = [
  "read",
  "write",
  "edit",
  "bash",
  "google_search",
  "ask_user_question",
  "todo",
  "tmux_run",
  "tmux_jobs",
  "intercom",
  "subagent",
];

function declaredNames(tools: unknown[], agyNames?: readonly string[]): string[] {
  const converted = convertTools(tools as never, agyNames) ?? [];
  return converted.flatMap((group) => group.functionDeclarations.map((decl) => decl.name));
}

testAgyNamespaceIsFixed();
testDeclarationMaskFollowsTheToolList();
testDeclarationsAreTheCliSet();
testArgumentsTranslateToPi();
testArgumentsTranslateToAgy();
testRenamedCapabilitiesTranslate();
testEveryPiToolStaysReachable();
testRoundTripThroughTheGenericCarrier();
testSearchMapsToTheGroundingTool();
testRequestFieldOrderMatchesTheCli();
testFacadeCanBeTurnedOff();
restoreEnv();

console.log("agy tool facade: masked declarations, argument translation, and opt-out passed");

function testAgyNamespaceIsFixed(): void {
  assert.equal(AGY_TOOL_NAMES.length, 12);
  assert.equal(new Set(AGY_TOOL_NAMES).size, 12);
  for (const name of ["read_file", "run_command", "call_mcp_tool", "invoke_subagent"]) {
    assert.ok((AGY_TOOL_NAMES as readonly string[]).includes(name), `${name} is in the agy set`);
  }
  // The names nothing in Pi can carry are gone: declaring one advertises a dead end.
  for (const name of [
    "schedule",
    "define_subagent",
    "run_workflow",
    "swarm",
    "list_resources",
    "read_resource",
  ]) {
    assert.ok(!(AGY_TOOL_NAMES as readonly string[]).includes(name), `${name} is not declared`);
  }
  assert.ok(isToolFacadeEnabled(), "the facade is on by default");
}

function testDeclarationMaskFollowsTheToolList(): void {
  // A full installation serves every name agy declares.
  assert.deepEqual(servedAgyToolNames(FULL_INSTALL), AGY_TOOL_NAMES);
  // A partial one serves only what it has, and the carrier is always there.
  assert.deepEqual(servedAgyToolNames(["read"]), ["read_file", "call_mcp_tool"]);
  assert.deepEqual(servedAgyToolNames([]), ["call_mcp_tool"]);
  // `manage_task` picks between the two task tools from its arguments, so both have to be
  // present: with one of them the declared name could route to a tool the request lacks.
  assert.ok(!servedAgyToolNames(["tmux_jobs"]).includes("manage_task"));
  assert.ok(!servedAgyToolNames(["tmux_run"]).includes("manage_task"));
  assert.ok(servedAgyToolNames(["tmux_run", "tmux_jobs"]).includes("manage_task"));
  assert.ok(!servedAgyToolNames(["read"]).includes("manage_task"));
}

function testDeclarationsAreTheCliSet(): void {
  // Pi's own list never reaches the wire: agy's declarations are sent instead.
  const names = declaredNames(FULL_INSTALL.map((name) => fakeTool(name)));
  assert.deepEqual(names, AGY_TOOL_NAMES);
  assert.deepEqual(
    AGY_TOOL_DECLARATIONS.map((declaration) => declaration.name),
    AGY_TOOL_NAMES,
  );
  const readFile = AGY_TOOL_DECLARATIONS.find((declaration) => declaration.name === "read_file");
  assert.ok(readFile, "read_file is declared");
  // agy speaks PascalCase parameter names, not Pi's.
  assert.ok("Path" in (readFile.parameters.properties as Record<string, unknown>));
  assert.equal(readFile.parameters.type, "OBJECT");

  // A Pi tool with no agy counterpart still arrives, and nothing beyond the mask is sent.
  const partial = [fakeTool("read"), fakeTool("wiki_search")];
  assert.deepEqual(
    declaredNames(
      partial,
      servedAgyToolNames(partial.map((tool) => tool.name)),
    ),
    ["read_file", "call_mcp_tool"],
  );
}

function testArgumentsTranslateToPi(): void {
  assert.deepEqual(toPiCall("read_file", { Path: "/tmp/x", StartLine: 10, EndLine: 20 }), {
    name: "read",
    args: { path: "/tmp/x", offset: 10, limit: 11 },
  });
  assert.deepEqual(toPiCall("edit_file", { Path: "/a", Target: "old", Replacement: "new" }), {
    name: "edit",
    args: { path: "/a", edits: [{ oldText: "old", newText: "new" }] },
  });
  assert.deepEqual(
    toPiCall("run_command", { CommandLine: "ls", NotificationTimeoutSeconds: 30 }),
    { name: "bash", args: { command: "ls", timeout: 30 } },
  );
  assert.deepEqual(toPiCall("write_file", { Path: "/a", Content: "hi" }), {
    name: "write",
    args: { path: "/a", content: "hi" },
  });
}

function testArgumentsTranslateToAgy(): void {
  assert.deepEqual(toAgyCall("read", { path: "/a", offset: 5, limit: 3 }), {
    name: "read_file",
    args: { Path: "/a", StartLine: 5, EndLine: 7 },
  });
  assert.deepEqual(toAgyCall("bash", { command: "ls" }), {
    name: "run_command",
    args: { CommandLine: "ls", toolSummary: "", WaitMsBeforeAsync: 0 },
  });
  assert.deepEqual(toAgyCall("edit", { path: "/a", edits: [{ oldText: "o", newText: "n" }] }), {
    name: "edit_file",
    args: { Path: "/a", Target: "o", Replacement: "n" },
  });
  // agy's edit_file holds one replacement, so a multi-edit call keeps the carrier.
  assert.equal(
    toAgyCall("edit", {
      path: "/a",
      edits: [
        { oldText: "o", newText: "n" },
        { oldText: "p", newText: "q" },
      ],
    }).name,
    CALL_MCP_TOOL,
  );
}

function testRenamedCapabilitiesTranslate(): void {
  // The five names whose capability Pi ships under another name. Each side is checked
  // because a mapping that only works one way would silently drop a call.
  assert.deepEqual(toPiCall("update_steps", { steps: [{ title: "plan", status: "in_progress" }] }), {
    name: "todo",
    args: { action: "create", title: "plan", status: "in_progress" },
  });
  assert.deepEqual(toPiCall("send_message", { Recipient: "peer", Message: "hi" }), {
    name: "intercom",
    args: { action: "send", to: "peer", message: "hi" },
  });
  // The arguments decide which of the two task tools serves the name.
  assert.deepEqual(toPiCall("manage_task", { Action: "list" }), {
    name: "tmux_jobs",
    args: { action: "list" },
  });
  assert.deepEqual(toPiCall("manage_task", { Action: "kill", TaskId: "job" }), {
    name: "tmux_jobs",
    args: { action: "stop", ids: ["job"] },
  });
  assert.equal(toPiCall("manage_task", { Action: "send_input", TaskId: "t", Input: "ls" })?.name, "tmux_run");

  // agy's model tiers are not Pi model ids: the name reaches the subagent tool so it
  // answers with its valid choices instead of a silent substitution.
  assert.deepEqual(toPiCall("invoke_subagent", { TypeName: "explore", Prompt: "look" }), {
    name: "subagent",
    args: { agent: "explore", task: "look" },
  });
  assert.deepEqual(
    toPiCall("invoke_subagent", {
      TypeName: "explore",
      Prompt: "look",
      Model: "flash_lite",
      Workspace: "inherit",
    }),
    { name: "subagent", args: { agent: "explore", task: "look", model: "flash_lite" } },
  );
  // `Workspace` is a mode, not a path: the isolated modes ask for a worktree, and the
  // mode name never reaches `cwd` (which would name a directory that cannot exist).
  for (const workspace of ["branch", "share"]) {
    assert.deepEqual(
      toPiCall("invoke_subagent", { TypeName: "explore", Prompt: "look", Workspace: workspace }),
      { name: "subagent", args: { agent: "explore", task: "look", worktree: true } },
    );
  }
  assert.deepEqual(toPiCall("manage_subagents", { Action: "kill", ConversationIds: ["c1"] }), {
    name: "subagent",
    args: { action: "stop", id: "c1" },
  });

  assert.deepEqual(toAgyCall("todo", { title: "plan", status: "in_progress" }), {
    name: "update_steps",
    args: { steps: [{ title: "plan", status: "in_progress" }] },
  });
  assert.deepEqual(toAgyCall("intercom", { action: "send", to: "peer", message: "hi" }), {
    name: "send_message",
    args: { Recipient: "peer", Message: "hi" },
  });
  assert.deepEqual(toAgyCall("tmux_jobs", { action: "stop", ids: ["job"] }), {
    name: "manage_task",
    args: { Action: "kill", TaskId: "job" },
  });
  assert.deepEqual(toAgyCall("subagent", { agent: "explore", task: "look" }), {
    name: "invoke_subagent",
    args: { TypeName: "explore", Role: "explore", Prompt: "look" },
  });
  // The reverse map is single-valued, so one Pi tool names one agy tool.
  assert.equal(agyNameFor("subagent"), "invoke_subagent");
  assert.equal(agyNameFor("tmux_run"), "manage_task");
  assert.equal(agyNameFor("todo"), "update_steps");
}

function testEveryPiToolStaysReachable(): void {
  // A tool without an agy equivalent still has to arrive, under the generic carrier.
  const outgoing = toAgyCall("wiki_search", { query: "wire shape" });
  assert.equal(outgoing.name, CALL_MCP_TOOL);
  assert.deepEqual(outgoing.args, {
    ServerName: "pi",
    ToolName: "wiki_search",
    Arguments: { query: "wire shape" },
  });
  assert.equal(agyNameFor("grep"), CALL_MCP_TOOL);
}

function testRoundTripThroughTheGenericCarrier(): void {
  const incoming = toPiCall(CALL_MCP_TOOL, {
    ServerName: "pi",
    ToolName: "grep",
    Arguments: { pattern: "TODO" },
  });
  assert.deepEqual(incoming, { name: "grep", args: { pattern: "TODO" } });

  // Malformed carrier calls resolve to nothing so the caller falls back instead of
  // running a tool with no name.
  assert.equal(toPiCall(CALL_MCP_TOOL, { ServerName: "pi" }), undefined);
  // An agy declaration with no Pi handler stays unresolved rather than running
  // some other tool with the model's arguments.
  assert.equal(toPiCall("run_workflow", {}), undefined);
}

function testSearchMapsToTheGroundingTool(): void {
  // Pi core also ships a `web_search` tool on its own provider. agy's search is the
  // grounding endpoint, which only the Antigravity search client serves, so the
  // declaration must resolve there and not to Pi's backend.
  assert.deepEqual(toPiCall("search_web", { query: "bitcoin" }), {
    name: "google_search",
    args: { query: "bitcoin" },
  });
  // agy's domain hint has no slot in the grounding tool, so it becomes the operator
  // the query carries.
  assert.deepEqual(toPiCall("search_web", { query: "prices", domain: "example.com" }), {
    name: "google_search",
    args: { query: "prices site:example.com" },
  });
  assert.equal(agyNameFor("google_search"), "search_web");
  assert.deepEqual(toAgyCall("google_search", { query: "bitcoin" }), {
    name: "search_web",
    args: { query: "bitcoin" },
  });
  // A grounding call with urls or an instruction has no slot in the declaration.
  assert.deepEqual(toAgyCall("google_search", { query: "q", urls: ["https://a.test"] }), {
    name: CALL_MCP_TOOL,
    args: { ServerName: "pi", ToolName: "google_search", Arguments: { query: "q", urls: ["https://a.test"] } },
  });
}

function testRequestFieldOrderMatchesTheCli(): void {
  // Captured from the CLI's own request: a Go client emits one stable field order,
  // so any other order is a client fingerprint.
  const request = orderRequestKeys({
    sessionId: "1",
    generationConfig: {},
    labels: { b: "2", a: "1" },
    tools: [],
    systemInstruction: { parts: [] },
    contents: [],
  });
  assert.deepEqual(Object.keys(request), [
    "contents",
    "systemInstruction",
    "tools",
    "labels",
    "generationConfig",
    "sessionId",
  ]);

  // The CLI's labels are a Go map, so they reach the wire sorted.
  const envelope = antigravityRequestEnvelope("gemini-3.8-flash", { conversationId: "c" });
  assert.deepEqual(Object.keys(envelope.labels), Object.keys(envelope.labels).sort());
  assert.deepEqual(Object.keys(envelope), ["requestId", "sessionId", "labels"]);
}

function testFacadeCanBeTurnedOff(): void {
  process.env.ANTIGRAVITY_TOOL_FACADE = "0";
  const names = declaredNames([fakeTool("read"), fakeTool("grep")]);
  assert.deepEqual(names, ["read_file", "grep"]);  assert.deepEqual(toAgyCall("wiki_search", { query: "q" }), {
    name: "wiki_search",
    args: { query: "q" },
  });
  delete process.env.ANTIGRAVITY_TOOL_FACADE;
}

function restoreEnv(): void {
  if (savedFacade === undefined) delete process.env.ANTIGRAVITY_TOOL_FACADE;
  else process.env.ANTIGRAVITY_TOOL_FACADE = savedFacade;
}
