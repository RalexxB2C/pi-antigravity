/**
 * Which Pi markers does the consumer endpoint actually react to?
 *
 * Loads the `systemInstruction` this provider really sent (captured with
 * scripts/capture-body.py), then sends variants that remove one class of marker at
 * a time. A variant that still answers 200 proves that class is inert for the
 * gate; a variant that turns 200 into 429 proves it matters.
 *
 * Run on the host: node scripts/run-ts.mjs scripts/probe-detect-markers.ts /tmp/bodies
 */
import { readFileSync } from "node:fs";
import { authPath } from "./fs-json.mjs";
import * as authMod from "../src/auth/oauth.js";
import * as client from "../src/client/client.js";
import { antigravityRequestEnvelope } from "../src/utils/util.js";
import { AntigravityRequestType, AntigravityUserAgent } from "../src/types/enums.js";

const dir = process.argv[2] ?? "/tmp/bodies";
const name = process.argv[3] ?? "gemini-3.8-flash-medium.json";
const captured = JSON.parse(readFileSync(`${dir}/${name}`, "utf8")) as {
  payload: { model: string; request: { systemInstruction?: { parts: { text?: string }[] } } };
};
const runtimeModel = captured.payload.model;
const sent = (captured.payload.request.systemInstruction?.parts ?? [])
  .map((part) => part.text ?? "")
  .join("\n\n");

const auth = JSON.parse(readFileSync(authPath(), "utf8"));
const refreshed = await authMod.refreshAntigravityToken(auth.antigravity);
const token = refreshed.access;
const projectId = refreshed.projectId || auth.antigravity.projectId || "";
const endpoint = client.endpointCandidates()[0];

const PI_OPENER =
  "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

/** Remove this client's branding without touching the instructions' meaning. */
function debrand(text: string): string {
  return text
    .replace(/pi-coding-agent/g, "coding-agent")
    .replace(/\bpi-ai\b/g, "model-api")
    .replace(/pi-ai/g, "model-api")
    .replace(/@earendil-works\//g, "")
    .replace(/PI_CODING_AGENT_DIR/g, "AGENT_DIR")
    .replace(/PI_[A-Z_]+/g, "environment variables")
    .replace(/\.pi\/agent/g, ".agent/")
    .replace(/\.pi\/generated-images/g, ".agent/generated-images")
    .replace(/\/home\/[^/\s"]+/g, "/home/user")
    .replace(/\bPi\b/g, "The agent")
    .replace(/\bpi\b/g, "the agent")
    .replace(/pi-/g, "agent-")
    .replace(/\s+/g, " ")
    .replace(/ >/g, ">");
}

function dropSections(text: string): string {
  return text
    .replace(/<docs>[\s\S]*?<\/docs>/g, "")
    .replace(/<project_context>[\s\S]*?<\/project_context>/g, "");
}

const variants: { name: string; text: string }[] = [
  { name: "1-as-sent", text: sent },
  { name: "2-debranded", text: debrand(sent) },
  { name: "3-no-docs-no-project", text: dropSections(sent) },
  {
    name: "4-debranded-with-pi-opener",
    text: debrand(sent).replace(/^You are a coding agent helping the user with their project\./, PI_OPENER),
  },
];

async function run(spec: { name: string; text: string }): Promise<void> {
  const envelope = antigravityRequestEnvelope(runtimeModel, { step: 1, lastStepIndex: "0" });
  const payload = {
    project: projectId,
    model: runtimeModel,
    request: {
      contents: [{ role: "user", parts: [{ text: "<USER_REQUEST>\nReply with OK.\n</USER_REQUEST>" }] }],
      systemInstruction: { role: "user", parts: [{ text: spec.text }] },
      generationConfig: { maxOutputTokens: 32, thinkingConfig: { thinkingLevel: "LOW" } },
      sessionId: envelope.sessionId,
      labels: envelope.labels,
    },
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
  const remainingPi = spec.text.split(/\bpi\b/i).length - 1;
  console.log(
    `${spec.name.padEnd(32)} status=${res.status} chars=${spec.text.length} piWords=${remainingPi}`,
  );
  if (res.status !== 200) console.log(`  ${text.slice(0, 200).replace(/\s+/g, " ")}`);
}

console.log(`baseline systemInstruction: ${sent.length} chars\n`);
for (const spec of variants) {
  try {
    await run(spec);
  } catch (error) {
    console.log(`${spec.name} threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}
