/**
 * The tool namespace the official agy CLI declares.
 *
 * A captured agy 1.5.20 turn declares fifteen fixed names
 * (`read_file` … `ask_question`, in that order). The three MCP names below are
 * agy's own (`call_mcp_tool`, `list_resources`, `read_resource`): the CLI emits
 * them when MCP servers are configured, which is also why this client always
 * declares them — Pi tools without an agy equivalent need a carrier, and a
 * different name would be a namespace no agy build has ever sent.
 *
 * The declarations themselves are copied verbatim into
 * `agy-tool-declarations.ts`. This module maps between that namespace and Pi's
 * tools in both directions: an incoming `functionCall` is translated to the Pi
 * tool plus arguments it means, and a Pi call that must be rendered back onto the
 * wire is translated to the agy name plus PascalCase arguments.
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

/**
 * The names a captured agy 1.5.20 *subagent* turn declares, in wire order. It is a
 * different, shorter list than the parent's: no `write_file`, no `run_command`, no
 * workflow names, plus `generate_image`, which the parent never declares. Filtering
 * to it is what makes a child turn look like a child turn on the wire.
 */
export const AGY_SUBAGENT_TOOL_NAMES = [
  "send_message",
  "read_file",
  "search_web",
  "schedule",
  "generate_image",
  "manage_task",
] as const;

/**
 * Whether this process is a Pi subagent child. Pi's `pi-subagents` extension marks
 * every child with `PI_SUBAGENT_CHILD=1`, so one environment read decides both the
 * prompt shape and the declared tool namespace.
 */
export function isSubagentTurn(): boolean {
  return process.env.PI_SUBAGENT_CHILD === "1";
}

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
  // agy's search is the Antigravity grounding endpoint, which is Pi's google_search
  // tool here. Pi core also ships a web_search tool backed by its own provider; mapping
  // agy's name onto that one would send the model's searches to the wrong backend.
  search_web: "google_search",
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

/**
 * Build the outgoing call part name and args for a Pi tool the model already
 * chose. Arguments are rewritten into the agy declaration's shape so a replayed
 * history looks like a CLI transcript rather than a Pi one.
 */
export function toAgyCall(name: string, args: unknown): { name: string; args: unknown } {
  if (!isToolFacadeEnabled()) return { name, args };
  const agyName = AGY_BY_PI.get(name);
  if (agyName && isRecord(args)) {
    const converted = TO_AGY_ARGS[agyName]?.(args);
    if (converted) return { name: agyName, args: converted };
  }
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
  if (!isRecord(args)) return { name: piName, args };
  const converted = TO_PI_ARGS[name]?.(args);
  return { name: piName, args: converted ?? args };
}

/** agy arguments → Pi arguments, for the declarations Pi can serve. */
const TO_PI_ARGS: Record<string, (args: Record<string, unknown>) => Record<string, unknown>> = {
  read_file: (args) => {
    const out: Record<string, unknown> = { path: asString(args.Path) };
    const start = asNumber(args.StartLine);
    const end = asNumber(args.EndLine);
    if (start !== undefined) out.offset = start;
    if (start !== undefined && end !== undefined && end >= start) out.limit = end - start + 1;
    return out;
  },
  write_file: (args) => ({
    path: asString(args.Path),
    content: asString(args.Content),
  }),
  edit_file: (args) => ({
    path: asString(args.Path),
    edits: [{ oldText: asString(args.Target), newText: asString(args.Replacement) }],
  }),
  run_command: (args) => {
    const out: Record<string, unknown> = { command: asString(args.CommandLine) };
    const timeout = asNumber(args.NotificationTimeoutSeconds);
    if (timeout !== undefined) out.timeout = timeout;
    return out;
  },
  // agy declares only a query and a domain hint; the grounding tool has no domain knob.
  search_web: (args) => ({ query: asString(args.query) }),
};

/** Pi arguments → agy arguments, for calls replayed onto the wire. */
const TO_AGY_ARGS: Record<
  string,
  (args: Record<string, unknown>) => Record<string, unknown> | undefined
> = {
  read_file: (args) => {
    const out: Record<string, unknown> = { Path: asString(args.path) };
    const offset = asNumber(args.offset);
    const limit = asNumber(args.limit);
    if (offset !== undefined) out.StartLine = offset;
    if (offset !== undefined && limit !== undefined) out.EndLine = offset + limit - 1;
    return out;
  },
  write_file: (args) => ({ Path: asString(args.path), Content: asString(args.content) }),
  edit_file: (args) => {
    if (!Array.isArray(args.edits)) return undefined;
    // agy's edit_file carries one replacement, so anything else keeps the carrier.
    if (args.edits.length !== 1) return undefined;
    const edit: unknown = args.edits[0];
    if (!isRecord(edit)) return undefined;
    return {
      Path: asString(args.path),
      Target: asString(edit.oldText),
      Replacement: asString(edit.newText),
    };
  },
  run_command: (args) => ({
    CommandLine: asString(args.command),
    toolSummary: "",
    WaitMsBeforeAsync: 0,
  }),
  // Extra grounding arguments (instruction, urls) have no slot in agy's declaration,
  // so those calls keep the generic carrier instead of losing them.
  search_web: (args) => {
    const urls = args.urls;
    const instruction = args.instruction;
    if (Array.isArray(urls) && urls.length > 0) return undefined;
    if (typeof instruction === "string" && instruction.trim().length > 0) return undefined;
    return { query: asString(args.query) };
  },
  ask_question: (args) =>
    Array.isArray(args.questions) ? { questions: args.questions } : undefined,
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
