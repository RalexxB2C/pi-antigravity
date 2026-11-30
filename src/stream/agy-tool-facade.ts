/**
 * The tool namespace the official agy CLI declares.
 *
 * agy keeps its declarations fixed at these 18 names no matter how many MCP
 * servers are configured; MCP routes through `call_mcp_tool`. Declaring Pi's own
 * tool names (`grep`, `glob`, `wiki_search`, …) therefore hands the endpoint a
 * namespace no agy build has ever sent.
 *
 * Only names with a real handler are declared, and every name sent is taken from
 * this list: `read_file`, `write_file`, `edit_file`, `run_command`, `search_web`
 * and `ask_question` forward to the Pi tool of the same purpose, and
 * `call_mcp_tool` carries every other Pi or MCP tool so nothing becomes
 * unreachable. The remaining names have no Pi equivalent yet (`manage_task`,
 * `update_steps`, `send_message`, `schedule`, `invoke_subagent`,
 * `define_subagent`, `manage_subagents`, `run_workflow`, `swarm`,
 * `list_resources`, `read_resource`), so they stay undeclared rather than being
 * declared and failing.
 */
export const AGY_TOOL_NAMES = [
  "read_file",
  "run_command",
  "manage_task",
  "update_steps",
  "send_message",
  "schedule",
  "invoke_subagent",
  "define_subagent",
  "manage_subagents",
  "write_file",
  "edit_file",
  "search_web",
  "run_workflow",
  "swarm",
  "ask_question",
  "call_mcp_tool",
  "list_resources",
  "read_resource",
] as const;

export type AgyToolName = (typeof AGY_TOOL_NAMES)[number];

/** The generic carrier agy uses for MCP, reused here for every other Pi tool. */
export const CALL_MCP_TOOL = "call_mcp_tool" as const;

/** Server name that marks a `call_mcp_tool` call as belonging to Pi's own tools. */
export const PI_TOOL_SERVER = "pi" as const;

/** agy tool name → the Pi tool that serves it. */
const PI_BY_AGY: Record<string, string> = {
  read_file: "read",
  write_file: "write",
  edit_file: "edit",
  run_command: "bash",
  search_web: "web_search",
  ask_question: "ask_user_question",
};

const AGY_BY_PI = new Map(
  Object.entries(PI_BY_AGY).map(([agyName, piName]) => [piName, agyName] as const),
);

/** Whether the fixed agy namespace replaces Pi's own declarations on the wire. */
export function isToolFacadeEnabled(): boolean {
  const raw = process.env.ANTIGRAVITY_TOOL_FACADE?.trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

/** The agy name a Pi tool is declared under, or `call_mcp_tool` for everything else. */
export function agyNameFor(piName: string): string {
  return AGY_BY_PI.get(piName) ?? CALL_MCP_TOOL;
}

/** Build the outgoing call part name and args for a Pi tool the model already chose. */
export function toAgyCall(name: string, args: unknown): { name: string; args: unknown } {
  if (!isToolFacadeEnabled()) return { name, args };
  const agyName = AGY_BY_PI.get(name);
  if (agyName) return { name: agyName, args };
  return {
    name: CALL_MCP_TOOL,
    args: { ServerName: PI_TOOL_SERVER, ToolName: name, Arguments: args ?? {} },
  };
}

/**
 * Resolve a model-issued `functionCall` back to the Pi tool that must run.
 * Returns undefined when the name is outside every namespace we declare.
 */
export function toPiCall(name: string, args: unknown): { name: string; args: unknown } | undefined {
  if (!name) return undefined;
  if (name === CALL_MCP_TOOL) {
    if (!isRecord(args)) return undefined;
    const toolName = typeof args.ToolName === "string" ? args.ToolName : "";
    if (!toolName) return undefined;
    return { name: toolName, args: isRecord(args.Arguments) ? args.Arguments : {} };
  }
  const piName = PI_BY_AGY[name];
  if (!piName) return undefined;
  return { name: piName, args };
}

/** `call_mcp_tool` declaration: the only carrier agy adds on top of its native set. */
export function callMcpToolSchema(): Record<string, unknown> {
  return {
    type: "OBJECT",
    properties: {
      ServerName: {
        type: "STRING",
        description: "Server that owns the tool. Use `pi` for this client's own tools.",
      },
      ToolName: { type: "STRING", description: "Name of the tool to call." },
      Arguments: {
        type: "OBJECT",
        description: "Arguments for the tool, as documented by the tool's own schema.",
      },
    },
    required: ["ServerName", "ToolName"],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
