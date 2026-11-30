/**
 * The agy tool facade: the declaration set stays inside agy's own namespace, and
 * every Pi tool stays reachable through `call_mcp_tool`.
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
import { convertTools } from "../src/stream/stream.js";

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
testDeclarationsStayInsideTheNamespace();
testEveryPiToolStaysReachable();
testRoundTripThroughTheGenericCarrier();
testFacadeCanBeTurnedOff();
restoreEnv();

console.log("agy tool facade: namespace, declarations, carrier round-trip, and opt-out passed");

function testAgyNamespaceIsFixed(): void {
  assert.equal(AGY_TOOL_NAMES.length, 18);
  assert.equal(new Set(AGY_TOOL_NAMES).size, 18);
  for (const name of ["read_file", "run_command", "call_mcp_tool", "swarm"]) {
    assert.ok((AGY_TOOL_NAMES as readonly string[]).includes(name), `${name} is in the agy set`);
  }
  assert.ok(isToolFacadeEnabled(), "the facade is on by default");
}

function testDeclarationsStayInsideTheNamespace(): void {
  const names = declaredNames([
    fakeTool("read"),
    fakeTool("bash"),
    fakeTool("grep"),
    fakeTool("wiki_search"),
  ]);

  assert.deepEqual(names, ["read_file", "run_command", CALL_MCP_TOOL]);
  for (const name of names) {
    assert.ok(
      (AGY_TOOL_NAMES as readonly string[]).includes(name),
      `${name} is a name agy declares`,
    );
  }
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

  // A tool with an agy name travels as that name, args untouched.
  assert.deepEqual(toAgyCall("bash", { command: "ls" }), {
    name: "run_command",
    args: { command: "ls" },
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

  assert.deepEqual(toPiCall("read_file", { path: "/tmp/x" }), {
    name: "read",
    args: { path: "/tmp/x" },
  });
  assert.deepEqual(toPiCall("search_web", { query: "q" }), {
    name: "web_search",
    args: { query: "q" },
  });

  // Malformed carrier calls resolve to nothing so the caller falls back instead of
  // running a tool with no name.
  assert.equal(toPiCall(CALL_MCP_TOOL, { ServerName: "pi" }), undefined);
  assert.equal(toPiCall("swarm", {}), undefined);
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
