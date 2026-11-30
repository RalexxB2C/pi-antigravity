/**
 * The agy tool facade: the wire carries the CLI's own 18 declarations verbatim,
 * calls are translated both ways, and every Pi tool stays reachable through
 * `call_mcp_tool`.
 */
import assert from "node:assert/strict";
import {
  AGY_TOOL_NAMES,
  CALL_MCP_TOOL,
  agyNameFor,
  isToolFacadeEnabled,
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

function declaredNames(tools: unknown[]): string[] {
  const converted = convertTools(tools as never) ?? [];
  return converted.flatMap((group) => group.functionDeclarations.map((decl) => decl.name));
}

testAgyNamespaceIsFixed();
testDeclarationsAreTheCliSet();
testArgumentsTranslateToPi();
testArgumentsTranslateToAgy();
testEveryPiToolStaysReachable();
testRoundTripThroughTheGenericCarrier();
testSearchMapsToTheGroundingTool();
testRequestFieldOrderMatchesTheCli();
testFacadeCanBeTurnedOff();
restoreEnv();

console.log("agy tool facade: fixed declarations, argument translation, and opt-out passed");

function testAgyNamespaceIsFixed(): void {
  assert.equal(AGY_TOOL_NAMES.length, 18);
  assert.equal(new Set(AGY_TOOL_NAMES).size, 18);
  for (const name of ["read_file", "run_command", "call_mcp_tool", "swarm"]) {
    assert.ok((AGY_TOOL_NAMES as readonly string[]).includes(name), `${name} is in the agy set`);
  }
  assert.ok(isToolFacadeEnabled(), "the facade is on by default");
}

function testDeclarationsAreTheCliSet(): void {
  const names = declaredNames([fakeTool("read"), fakeTool("bash"), fakeTool("wiki_search")]);

  // Pi's own list never reaches the wire: the CLI set is sent verbatim.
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
  assert.equal(toPiCall("swarm", {}), undefined);
  assert.equal(toPiCall("update_steps", { steps: [] }), undefined);
}

function testSearchMapsToTheGroundingTool(): void {
  // Pi core also ships a `web_search` tool on its own provider. agy's search is the
  // grounding endpoint, which only the Antigravity search client serves, so the
  // declaration must resolve there and not to Pi's backend.
  assert.deepEqual(toPiCall("search_web", { query: "bitcoin" }), {
    name: "google_search",
    args: { query: "bitcoin" },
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
  assert.deepEqual(names, ["read_file", "grep"]);
  assert.deepEqual(toAgyCall("wiki_search", { query: "q" }), {
    name: "wiki_search",
    args: { query: "q" },
  });
  delete process.env.ANTIGRAVITY_TOOL_FACADE;
}

function restoreEnv(): void {
  if (savedFacade === undefined) delete process.env.ANTIGRAVITY_TOOL_FACADE;
  else process.env.ANTIGRAVITY_TOOL_FACADE = savedFacade;
}
