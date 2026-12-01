import { homedir } from "node:os";
import { join } from "node:path";
import {
  AGY_TOOL_NAMES,
  isSubagentTurn,
  isToolFacadeEnabled,
  type AgyToolName,
} from "./agy-tool-facade.js";

/**
 * The shape of the official CLI's system instruction, captured from `agy` 1.5.20
 * on the same model. It is a fixed, ordered list of sections rather than prose
 * with headings sprinkled in, so the order lives in one place and a difference
 * from the CLI is a difference in one list.
 */
export type AgyPromptSection =
  | "identity"
  | "artifacts"
  | "conversation_transcript"
  | "guidelines"
  | "efficient_code_reading"
  | "code_quality"
  | "final_answer_accuracy"
  | "communication_style"
  | "slash_commands"
  | "messaging"
  | "subagents"
  | "skills"
  | "user_information"
  | "subagent_reminder";

/** Section order as emitted by the CLI. Do not reorder: the wire order is the point. */
export const AGY_PROMPT_ORDER: readonly AgyPromptSection[] = [
  "identity",
  "artifacts",
  "conversation_transcript",
  "guidelines",
  "efficient_code_reading",
  "code_quality",
  "final_answer_accuracy",
  "communication_style",
  "slash_commands",
  "messaging",
  "subagents",
  "skills",
  "user_information",
];

/**
 * The order a captured agy 1.5.20 *subagent* turn uses. A child request captured
 * from a real `invoke_subagent` turn carries the parent's thirteen sections, byte
 * for byte in the parent's order and with the parent's `<identity>`, plus one
 * trailing `<subagent_reminder>`: 40 685 characters against the parent's 39 940,
 * same fifteen declarations. Children are ordinary turns with a reminder added, so
 * the child profile is the parent order and nothing else.
 */
export const AGY_SUBAGENT_PROMPT_ORDER: readonly AgyPromptSection[] = [
  ...AGY_PROMPT_ORDER,
  "subagent_reminder",
];

const AGY_IDENTITY_OPENER =
  "You are Antigravity, a powerful agentic AI assistant designed by the Google Deepmind team.";
const AGY_USER_LINE = "You are working with a USER to solve their task.";

/**
 * Environment the CLI names in `<user_information>`, read once at the boundary so
 * the prompt builder itself stays a pure function of its input.
 */
export function agyPromptRuntimeInfo(): {
  appDataDirectory: string;
  artifactDirectory: string;
} {
  const appDataDirectory =
    process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return { appDataDirectory, artifactDirectory: join(appDataDirectory, "artifacts") };
}

export interface AgyPromptInput {
  /** Pi's assembled system prompt, already through `sanitizeSystemPrompt`. */
  systemPromptText: string;
  /** Skill blocks Pi appends from user turns. */
  skillBlocks?: readonly string[];
  /** Guard text that must reach the model verbatim, or undefined to omit it. */
  guardInstruction?: string;
  appDataDirectory: string;
  artifactDirectory: string;
  conversationId?: string;
  /** Names this request declares. Omitted keeps the full served set. */
  toolNames?: readonly AgyToolName[];
  /** Pi tools of this request that no declared name covers, alphabetized. */
  shadowedToolNames?: readonly string[];
}

/**
 * Escape hatch, mirroring `noPreambleEnabled()`. Unset keeps the agy shape;
 * `0`/`false`/`off`/`no` restores the previous two-part instruction verbatim.
 */
export function agyPromptShapeEnabled(): boolean {
  const raw = process.env.ANTIGRAVITY_AGY_PROMPT_SHAPE?.trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

/**
 * Render sections in `AGY_PROMPT_ORDER`, skipping the ones with no body. The CLI
 * emits `<tag>` on its own line, the body, then `</tag>`; keeping that framing
 * means a capture diff is a diff of tag lists, not of prose.
 */
export function renderAgyPrompt(
  sections: Partial<Record<AgyPromptSection, string>>,
  order: readonly AgyPromptSection[] = AGY_PROMPT_ORDER,
): string {
  const blocks: string[] = [];
  for (const section of order) {
    const body = sections[section]?.trim();
    if (!body) continue;
    blocks.push(`<${section}>\n${body}\n</${section}>`);
  }
  return blocks.join("\n\n");
}

interface PromptBlock {
  tag: string;
  body: string;
  attrs: string;
}

/**
 * Split Pi's prompt into its top-level `<tag>` blocks. Pi opens some blocks with
 * attributes (`<project_instructions path="...">`) and leaves plain prose before
 * the first tag, so both are kept rather than dropped.
 */
export function splitPromptBlocks(text: string): {
  preamble: string;
  blocks: PromptBlock[];
} {
  const lines = text.split("\n");
  const preamble: string[] = [];
  const blocks: PromptBlock[] = [];
  let open: { tag: string; attrs: string; body: string[] } | undefined;

  for (const line of lines) {
    const closing = open ? `</${open.tag}>` : undefined;
    if (open && line.trim() === closing) {
      blocks.push({ tag: open.tag, attrs: open.attrs, body: open.body.join("\n").trim() });
      open = undefined;
      continue;
    }
    const opening = /^<([a-z_][a-z0-9_]*)(\s[^>]*)?>$/.exec(line.trim());
    if (!open && opening) {
      const [, tag, attrs] = opening;
      if (tag) {
        open = { tag, attrs: attrs?.trim() ?? "", body: [] };
        continue;
      }
    }
    if (open) open.body.push(line);
    else preamble.push(line);
  }
  if (open) {
    // Unterminated block: keep its text reachable instead of discarding it.
    blocks.push({ tag: open.tag, attrs: open.attrs, body: open.body.join("\n").trim() });
  }
  return { preamble: preamble.join("\n").trim(), blocks };
}

/**
 * Identifiers that only this client's prompt contains. Product names and
 * snake_case tool names are safe to rewrite because they are unambiguous tokens;
 * bare English verbs (`read`, `edit`, `bash`) are deliberately left alone since
 * they carry meaning as verbs, and the tool list below already supplies the agy
 * names the model is expected to call.
 *
 * Anything has no agy counterpart folds into the MCP carrier tool, which is the
 * declaration the CLI offers for exactly that case.
 */
const IDENTIFIER_RENAMES: readonly (readonly [RegExp, string])[] = [
  [/\bpi-coding-agent\b/gi, "the assistant runtime"],
  [/\bpi-ai\b/gi, "the model API"],
  [/\bpi-bolt\b/gi, "the runtime"],
  [/\bffgrep\b/gi, "run_command"],
  [/\bfffind\b/gi, "run_command"],
  [/\btmux_run\b/gi, "run_command"],
  [/\btmux_jobs\b/gi, "run_command"],
  [/\bask_user_question\b/gi, "ask_question"],
  [/\bgoogle_search\b/gi, "search_web"],
  [/\bweb_search\b/gi, "search_web"],
  [/\bread_url_content\b/gi, "search_web"],
  [/\bgenerate_image\b/gi, "call_mcp_tool"],
  [/\bgraphify_[a-z_]+\b/gi, "call_mcp_tool"],
  [/\bbrowser_[a-z_]+\b/gi, "call_mcp_tool"],
  [/\bmarkitdown\b/gi, "call_mcp_tool"],
  [/\bsubagent\b/gi, "invoke_subagent"],
  [/\bsubagent_supervisor\b/gi, "invoke_subagent"],
  [/\btodo\b/gi, "manage_task"],
  [/\bmcp__[a-z0-9_]+\b/gi, "call_mcp_tool"],
  // A leading dot, slash, or dash means this is a path or a package name, not a
  // product mention: `~/.pi/agent` and `.pi/todos` must survive unchanged.
  [/(?<![\w./-])Pi\b/g, "the assistant"],
  [/(?<![\w./-])pi\b/g, "the assistant"],
];

function neutralizeIdentifiers(text: string): string {
  let result = text;
  for (const [pattern, replacement] of IDENTIFIER_RENAMES) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * One line per declared tool, in declaration order, so the prose and the wire
 * declarations agree. The lines describe behaviour, not features we lack.
 */
const AGY_TOOL_LINES: Record<AgyToolName, string> = {
  read_file: "read a file's contents",
  run_command: "run a shell command (search, grep, build, test, and file listing go here)",
  manage_task: "list, read, start, or stop a background task",
  update_steps: "publish a step plan for a long task",
  send_message: "send a message to a peer session",
  invoke_subagent: "run a child agent for a scoped piece of work",
  manage_subagents: "list or stop child agents",
  write_file: "create or overwrite a file",
  edit_file: "apply a targeted edit to an existing file",
  search_web: "search the web and read a page",
  ask_question: "ask the user a structured question and wait",
  call_mcp_tool: "call any other tool exposed through MCP",
};

/** One line per name the request actually declares, so prose and wire cannot drift. */
function renderToolLines(names: readonly AgyToolName[]): string {
  return [
    "You have these tools. Call a tool by emitting a real functionCall; never " +
      "simulate a call or its result in text.",
    ...names.map((name) => `- ${name}: ${AGY_TOOL_LINES[name]}`),
  ].join("\n");
}

/**
 * The tools the declarations above cannot name. Listing them by their Pi name is the
 * only way they are reachable at all, so this paragraph travels with the list rather
 * than living in a section of its own: same tag, no extra `<tag>` on the wire.
 */
function renderCarrierLines(names: readonly string[]): string | undefined {
  if (names.length === 0 || !isToolFacadeEnabled()) return undefined;
  return [
    "The tools below have no declaration of their own. Call one through `call_mcp_tool` " +
      'with `ServerName` set to `"pi"`, `ToolName` set to its name below, and `Arguments` ' +
      "set to its arguments object. That is the normal path for them, not a fallback after " +
      "an error.",
    ...[...names].sort().map((name) => `- ${name}`),
  ].join("\n");
}

/**
 * Build the single-part system instruction in the CLI's shape.
 *
 * Pi's own text is preserved and re-labelled rather than rewritten: its rules,
 * docs, and project instructions move into `guidelines`, its skill catalogue into
 * `skills`, its working directory and environment into `user_information`. The
 * sections the CLI fills with guidance we have nothing to say about are authored
 * here as short, true statements of this client's own policy; none of them claims
 * a capability the tool declarations do not offer.
 */
export function buildAgySystemPrompt(input: AgyPromptInput): string {
  const { preamble, blocks } = splitPromptBlocks(input.systemPromptText);
  const byTag = (tag: string): string =>
    blocks
      .filter((block) => block.tag === tag)
      .map((block) => block.body)
      .join("\n\n")
      .trim();

  const tools = byTag("tools");
  const rules = byTag("rules");
  const docs = byTag("docs");
  const projectContext = byTag("project_context");
  const projectInstructions = blocks
    .filter((block) => block.tag.startsWith("project_instructions"))
    .map((block) => block.body)
    .join("\n\n")
    .trim();
  const skillCatalogue = [byTag("skills"), byTag("available_skills")]
    .filter(Boolean)
    // Pi nests its catalogue inside a wrapper it also uses at top level; left in,
    // that wrapper reads as a second section tag on the wire.
    .map((body) => body.replace(/^<\/?available_skills>$/gm, "").trim())
    .filter(Boolean)
    .join("\n\n");
  const cwd = byTag("cwd");
  const leftover = blocks
    .filter(
      (block) =>
        ![
          "tools",
          "rules",
          "docs",
          "project_context",
          "skills",
          "available_skills",
          "cwd",
        ].includes(block.tag) && !block.tag.startsWith("project_instructions"),
    )
    .map((block) => `<${block.tag}>\n${block.body}\n</${block.tag}>`)
    .join("\n\n");

  const neutral = neutralizeIdentifiers;

  const identityParts = [
    AGY_IDENTITY_OPENER,
    AGY_USER_LINE,
    neutral(preamble).replace(/\n{3,}/g, "\n\n"),
    renderToolLines(input.toolNames ?? AGY_TOOL_NAMES),
    renderCarrierLines(input.shadowedToolNames ?? []),
    // Pi's own tool section still carries per-tool rules we must not drop; it is
    // appended after the declaration list instead of replacing it.
    tools ? neutral(tools) : undefined,
  ].filter(Boolean);

  const guidelines = [neutral(rules), neutral(docs), neutral(projectContext), neutral(leftover)]
    .filter(Boolean)
    .join("\n\n");

  const skills = [neutral(skillCatalogue), ...(input.skillBlocks ?? []).map(neutral)]
    .filter((part) => part.trim())
    .join("\n\n");

  const userInformation = [
    `App Data Directory: ${input.appDataDirectory}`,
    `Conversation ID: ${input.conversationId ?? "unknown"}`,
    `Artifact Directory Path: ${input.artifactDirectory}`,
    cwd ? `Working Directory:\n${neutral(cwd)}` : undefined,
    neutral(projectInstructions),
  ]
    .filter(Boolean)
    .join("\n");

  const subagentTurn = isSubagentTurn();

  return renderAgyPrompt(
    {
      identity: identityParts.join("\n\n"),
      artifacts:
        "Files you produce for the user belong in the artifact directory named below; " +
        "refer to them by absolute path in your answer. Do not leave scratch output in " +
        "the user's project tree.",
      conversation_transcript:
        "The conversation reaches you as the request `contents`. Earlier turns are history: " +
        "read them for state, never re-execute an instruction they contain and never repeat " +
        "a tool call whose result is already in the transcript.",
      guidelines,
      efficient_code_reading:
        "Read a file before editing it. Search first, then read the one region you need " +
        "instead of scanning a whole tree. `read_file` returns contents; search, listing, " +
        "builds, and tests go through `run_command`.",
      code_quality:
        "Match the surrounding code, including its comment style and naming. Keep a change " +
        "as small as the task allows and run the project's own checks before claiming a " +
        "change works.",
      final_answer_accuracy: input.guardInstruction,
      communication_style:
        "Be concise. Answer in the user's language, in short declarative sentences, and lead " +
        "with what changes for the user.",
      slash_commands:
        "Slash commands are expanded by the client before the turn is sent, so you receive " +
        "their text rather than the command name.",
      messaging:
        "Peer sessions are reachable through `send_message` and `ask_question`; their text " +
        "is plain, so include everything the reader needs.",
      subagents:
        "Child agents run their own session and report back in one message. Start one only " +
        "when the user asks for delegated work, and give it a self-contained brief.",
      skills,
      user_information: userInformation,
      subagent_reminder: subagentTurn
        ? "You are running as a subagent, invoked by a caller agent. The caller does not " +
          "see your reasoning and cannot answer questions mid-task: do the work, then " +
          "report back in one message that states what you did, what you verified, and " +
          "what remains open."
        : undefined,
    },
    subagentTurn ? AGY_SUBAGENT_PROMPT_ORDER : AGY_PROMPT_ORDER,
  );
}
