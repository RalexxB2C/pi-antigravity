/**
 * Premise probe for the two 429 workarounds in stream.ts: the
 * `INLINE_SYSTEM_CHAR_CAP = 126` fold and `sanitizeSystemPrompt`'s identity
 * rewrite. The agy 1.5.19 capture shows a 40 KB native `systemInstruction`
 * answering 200, so length alone cannot be the trigger. This probe isolates
 * length from the pi identity sentence against the live consumer endpoint.
 *
 * Run: node scripts/run-ts.mjs scripts/probe-system-prompt.ts
 * Costs four small prompts. Prints status codes and the first bytes of each body.
 */
import { readFileSync } from "node:fs";
import { authPath } from "./fs-json.mjs";
import * as authMod from "../src/auth/oauth.js";
import * as client from "../src/client/client.js";
import { antigravityRequestEnvelope } from "../src/utils/util.js";
import { AntigravityRequestType, AntigravityUserAgent } from "../src/types/enums.js";

const auth = JSON.parse(readFileSync(authPath(), "utf8"));
const creds = auth.antigravity as {
  refresh: string;
  access: string;
  expires: number;
  projectId?: string;
  email?: string;
  active?: boolean;
};

const refreshed = await authMod.refreshAntigravityToken(creds);
const token = refreshed.access;
const projectId = refreshed.projectId || creds.projectId || "";
const endpoint = client.endpointCandidates()[0];
const runtimeModel = process.env.PROBE_MODEL || "gemini-4-hydrogen-medium";

const PI_OPENER =
  "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

const PI_BODY = [
  PI_OPENER,
  "",
  "## Tools",
  "Use read_file to inspect files, run_command for shell work, and write_file or edit_file for changes.",
  "Prefer small, verifiable steps. Report paths exactly as they appear.",
  "",
  "## Style",
  "Be concise. Lead with what changes for the user.",
  Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: keep the answer short and grounded.`).join(
    "\n",
  ),
].join("\n");

const NEUTRAL_OPENER = "You are a coding agent helping the user with their project.";

/** Neutral filler at a target size, so length can be tested apart from the identity sentence. */
function sizedPrompt(chars: number, opener: string): string {
  const header = `${opener}\n\n## Notes\n`;
  const line = "Keep answers short, cite exact paths, and verify before claiming done.\n";
  const need = Math.max(0, chars - header.length);
  return header + line.repeat(Math.ceil(need / line.length)).slice(0, need);
}

type Case = { name: string; system?: string; inlineSystem?: boolean };

const cases: Case[] = [
  { name: "a-neutral-short", system: "You are a helpful assistant." },
  { name: "b-pi-identity-120ch", system: PI_OPENER },
  { name: "c-pi-identity-long-native", system: PI_BODY },
  {
    name: "d-pi-identity-long-neutral-native",
    system: PI_BODY.replace(PI_OPENER, NEUTRAL_OPENER),
  },
  { name: "e-pi-identity-long-inline", system: PI_BODY, inlineSystem: true },
  { name: "f-neutral-12k-native", system: sizedPrompt(12000, NEUTRAL_OPENER) },
  { name: "g-neutral-40k-native", system: sizedPrompt(40000, NEUTRAL_OPENER) },
  { name: "h-pi-identity-40k-native", system: sizedPrompt(40000, PI_OPENER) },
];

async function run(spec: Case): Promise<void> {
  const envelope = antigravityRequestEnvelope(runtimeModel, { step: 1, lastStepIndex: "0" });
  const userPart = { text: "<USER_REQUEST>\nReply with the single word OK.\n</USER_REQUEST>" };
  const request: Record<string, unknown> = {
    contents: [{ role: "user", parts: [spec.inlineSystem ? { text: `${spec.system}\n\n` } : {}, userPart].filter((p) => "text" in p && p.text) }],
    generationConfig: { maxOutputTokens: 64, thinkingConfig: { thinkingLevel: "LOW" } },
    sessionId: envelope.sessionId,
    labels: envelope.labels,
  };
  if (spec.system && !spec.inlineSystem) {
    request.systemInstruction = { role: "user", parts: [{ text: spec.system }] };
  }

  const payload = {
    project: projectId,
    model: runtimeModel,
    request,
    requestType: AntigravityRequestType.Agent,
    userAgent: AntigravityUserAgent.Antigravity,
    requestId: envelope.requestId,
  };

  const res = await fetch(`${endpoint}/v1internal:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { ...client.antigravityHeaders(token), Accept: "text/event-stream" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  const frames = text.split("\n").filter((line) => line.startsWith("data:"));
  const hasText = frames.some((line) => line.includes('"text"'));
  console.log(
    `${spec.name.padEnd(38)} status=${res.status} bytes=${text.length} frames=${frames.length} textFrame=${hasText} systemChars=${spec.system?.length ?? 0}${spec.inlineSystem ? " (inline)" : ""}`,
  );
  if (res.status !== 200) {
    console.log(`  body: ${text.slice(0, 400).replace(/\s+/g, " ")}`);
  }
}

for (const spec of cases) {
  try {
    await run(spec);
  } catch (error) {
    console.log(`${spec.name} threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}
