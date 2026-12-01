/**
 * The tool namespace the official agy CLI declares, minus the names whose capability
 * this provider has no way to serve.
 *
 * A captured agy 1.5.20 turn declares eighteen fixed names; six are dropped because
 * nothing in Pi can carry them (listed in `docs/adr/0001-dynamic-tool-declaration-mask.md`
 * and in the round 2 parity report). Declaring a name the model cannot reach is an
 * invitation into a dead end, and the prompt renders one line per declared name, so a
 * stale entry would advertise a tool call that always fails.
 *
 * The twelve that remain are all served: six map straight onto a Pi tool, five onto a
 * capability Pi does ship under another name, and `call_mcp_tool` is the carrier for
 * every other Pi tool. A name is only declared when the Pi tool behind it is present
 * on the request, so a partial installation sends a shorter list.
 */
export const AGY_TOOL_NAMES = [
  "read_file",
  "run_command",
  "manage_task",
  "update_steps",
  "send_message",
  "invoke_subagent",
  "manage_subagents",
  "write_file",
  "edit_file",
  "search_web",
  "ask_question",
  "call_mcp_tool",
] as const;

export type AgyToolName = (typeof AGY_TOOL_NAMES)[number];

/**
 * Whether this process is a Pi subagent child. Pi's `pi-subagents` extension marks
 * every child with `PI_SUBAGENT_CHILD=1`, and a captured `invoke_subagent` turn shows
 * a child differs from its parent only by an appended `<subagent_reminder>`: the same
 * thirteen prompt sections in the same order and the same fifteen declarations. This
 * flag therefore decides the reminder alone.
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
  // agy's four agent and task names each stand for a capability Pi ships under a
  // different name. The mapping is deliberately one-sided where Pi has fewer tools
  // than agy: `update_steps` and `manage_task` both reach a single Pi tool, and
  // `manage_subagents` and `invoke_subagent` both reach `subagent`.
  update_steps: "todo",
  manage_task: "tmux_jobs",
  send_message: "intercom",
  manage_subagents: "subagent",
  invoke_subagent: "subagent",
};

/**
 * The reverse direction needs the same argument-based choice as the forward one: a Pi
 * `subagent` call that stops a child is agy's control name, not its spawn name.
 */
const AGY_NAME_BY_ARGS: Record<string, (args: Record<string, unknown>) => string | undefined> = {
  subagent: (args) => (asString(args.action) === "stop" ? "manage_subagents" : undefined),
};

/**
 * One agy name can stand for more than one Pi tool, and the arguments decide which.
 * `manage_task` is the only such name: starting a task is `tmux_run`, while listing,
 * reading or stopping one is `tmux_jobs`.
 */
const PI_NAME_BY_ARGS: Record<string, (args: Record<string, unknown>) => string | undefined> = {
  manage_task: (args) => (asString(args.Action) === "send_input" ? "tmux_run" : "tmux_jobs"),
};

/**
 * Which Pi tools, when present on the request, make an agy name serveable. Every listed
 * tool must be present: `manage_task` picks between `tmux_run` and `tmux_jobs` from its
 * arguments, so an installation with only one of them could declare a name whose chosen
 * target is missing. `call_mcp_tool` is absent on purpose: the carrier serves any Pi tool,
 * so it is always declared.
 */
const SERVED_BY: Record<string, readonly string[]> = {
  read_file: ["read"],
  write_file: ["write"],
  edit_file: ["edit"],
  run_command: ["bash"],
  search_web: ["google_search"],
  ask_question: ["ask_user_question"],
  update_steps: ["todo"],
  manage_task: ["tmux_run", "tmux_jobs"],
  send_message: ["intercom"],
  invoke_subagent: ["subagent"],
  manage_subagents: ["subagent"],
};

/**
 * The declaration mask: the agy names this request can actually serve, in wire order.
 * A missing Pi tool drops its agy name rather than declaring a tool that would fail.
 */
export function servedAgyToolNames(piToolNames: Iterable<string>): AgyToolName[] {
  const present = new Set(piToolNames);
  return AGY_TOOL_NAMES.filter((name) => {
    const needed = SERVED_BY[name];
    if (!needed) return true;
    return needed.every((piName) => present.has(piName));
  });
}

/**
 * The complement of the mask: Pi tools of this request that no declared agy name covers,
 * so the carrier call is the only way to reach them. Alphabetical and deduplicated
 * because it is rendered into the system instruction as-is.
 */
export function uncoveredPiToolNames(
  piToolNames: Iterable<string>,
  declared: readonly AgyToolName[],
): string[] {
  const covered = new Set<string>();
  for (const name of declared) {
    for (const piName of SERVED_BY[name] ?? []) covered.add(piName);
  }
  return [...new Set(piToolNames)].filter((name) => !covered.has(name)).sort();
}

const AGY_BY_PI = new Map<string, string>([
  ...Object.entries(PI_BY_AGY).map(([agyName, piName]) => [piName, agyName] as const),
  // Two Pi tools can reach one agy name, and the derived map keeps only one of them.
  // Both are named here so the reverse direction covers every Pi tool it serves.
  ["tmux_run", "manage_task"],
  ["subagent", "invoke_subagent"],
]);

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
  const agyName = AGY_NAME_BY_ARGS[name]?.(isRecord(args) ? args : {}) ?? AGY_BY_PI.get(name);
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
  const piName = PI_NAME_BY_ARGS[name]?.(isRecord(args) ? args : {}) ?? PI_BY_AGY[name];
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
  // agy declares only a query and a domain hint; the grounding tool has no domain knob,
  // so a domain becomes the `site:` operator agy appends to the query text.
  search_web: (args) => {
    const query = asString(args.query);
    const domain = asString(args.domain).trim();
    return { query: domain ? `${query} site:${domain}`.trim() : query };
  },
  update_steps: (args) => {
    // Pi's todo tool takes one item per call, so the step the model is working on is
    // the one that becomes the todo; a whole checklist has no Pi carrier.
    const steps = Array.isArray(args.steps) ? args.steps.filter(isRecord) : [];
    const current =
      steps.find((step) => step.status === "in_progress") ??
      steps.find((step) => step.status === "pending") ??
      steps[0];
    const status = asString(current?.status);
    return {
      action: "create",
      title: asString(current?.title),
      ...(status ? { status: status === "in_progress" ? "in_progress" : status } : {}),
    };
  },
  manage_task: (args) => {
    const action = asString(args.Action);
    const taskId = asString(args.TaskId);
    // shortcut: agy's background tasks accept input; tmux_run only starts a command,
    // so `send_input` runs its text as a command in a job named by TaskId.
    if (action === "send_input") {
      return { name: taskId, command: asString(args.Input) };
    }
    if (action === "kill") return { action: "stop", ids: taskId ? [taskId] : [] };
    if (action === "status") return { action: "output", ids: taskId ? [taskId] : [] };
    return { action: "list" };
  },
  send_message: (args) => ({
    action: "send",
    to: asString(args.Recipient),
    message: asString(args.Message),
  }),
  invoke_subagent: (args) => {
    const out: Record<string, unknown> = {
      agent: asString(args.TypeName),
      task: asString(args.Prompt),
    };
    // agy's `Workspace` is a mode, not a path: `inherit` (the default) means the parent's
    // workspace, and only the two isolated modes need a flag here. Sending the mode name
    // as `cwd` would hand the subagent tool a directory that cannot exist.
    const workspace = asString(args.Workspace);
    if (workspace === "branch" || workspace === "share") out.worktree = true;
    // agy's `flash_lite|flash|pro` are its own names for a model tier, and Pi has no id
    // behind them. Passing one through makes the subagent tool reject it with its valid
    // choices, which is the explicit error the model needs — not a silent substitution.
    const model = asString(args.Model);
    if (model && model !== "inherit") out.model = model;
    return out;
  },
  manage_subagents: (args) => {
    const ids = Array.isArray(args.ConversationIds) ? args.ConversationIds.map(String) : [];
    if (asString(args.Action) === "list") return { action: "list" };
    return { action: "stop", ...(ids.length === 1 ? { id: ids[0] } : {}) };
  },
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
  update_steps: (args) => ({
    steps: [
      {
        title: asString(args.title),
        status: asString(args.status) || "in_progress",
      },
    ],
  }),
  manage_task: (args) => {
    const action = asString(args.action);
    const firstId = Array.isArray(args.ids) ? String(args.ids[0] ?? "") : "";
    if (action === "stop") return { Action: "kill", TaskId: firstId };
    if (action === "output" || action === "wait") return { Action: "status", TaskId: firstId };
    if (action === "run") {
      return { Action: "send_input", TaskId: asString(args.name), Input: asString(args.command) };
    }
    return { Action: "list" };
  },
  send_message: (args) => ({ Recipient: asString(args.to), Message: asString(args.message) }),
  invoke_subagent: (args) => ({
    TypeName: asString(args.agent),
    Role: asString(args.role) || asString(args.agent),
    Prompt: asString(args.task),
    ...(asString(args.model) ? { Model: asString(args.model) } : {}),
    ...(asString(args.cwd) ? { Workspace: asString(args.cwd) } : {}),
  }),
  manage_subagents: (args) => ({
    Action: asString(args.action) === "list" ? "list" : "kill",
    ...(asString(args.id) ? { ConversationIds: [asString(args.id)] } : {}),
  }),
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
