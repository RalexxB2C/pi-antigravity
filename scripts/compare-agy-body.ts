/**
 * Structural diff of the request bodies this client sends against a captured
 * request from the official `agy` CLI.
 *
 * The wire shape is what a server can compare between clients: field order, label
 * set, declared tools, generation config. Comparing it by eye against a HAR is how
 * the `search_web` → `web_search` mapping survived a review, so this script removes
 * the eye: it builds our agent and search bodies in process, normalizes the volatile
 * identifiers on both sides, and reports every structural difference.
 *
 * Run:
 *   node scripts/run-ts.mjs scripts/compare-agy-body.ts                  # ours (in process) vs fixtures
 *   node scripts/run-ts.mjs scripts/compare-agy-body.ts --ours cap.har   # a captured client HAR vs fixtures
 *   node scripts/run-ts.mjs scripts/compare-agy-body.ts --save agy.har   # refresh fixtures from an agy capture
 *
 * Exit code is 1 when a structural fact differs, 0 when only informational facts
 * (prompt text length, project id) differ.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, Context, Model } from "@earendil-works/pi-ai";
import { buildRequest } from "../src/stream/stream.ts";
import { buildSearchRequest } from "../src/search/search.ts";

type Json = { [key: string]: JsonValue };
type JsonValue = string | number | boolean | null | JsonValue[] | Json;

const FIXTURE_DIR = join(import.meta.dirname, "fixtures", "agy");
const AGENT_FIXTURE = join(FIXTURE_DIR, "agent-body.json");
const SEARCH_FIXTURE = join(FIXTURE_DIR, "search-body.json");

/** Paths whose values legitimately differ between two clients; reported, never fatal. */
const INFO_PATHS = new Set(["request.systemInstruction.parts[0].text", "project"]);

/**
 * Differences we know about, with the reason they stay. Anything not listed here is
 * drift: the list is what makes a new gap visible instead of buried in noise.
 */
const ACCEPTED = new Map<string, string>([
  [
    "request.tools[0].functionDeclarations.length",
    "pi tools outside agy's own names ride call_mcp_tool, so the MCP carrier declarations are always sent",
  ],
]);

interface Difference {
  path: string;
  ours: JsonValue;
  agy: JsonValue;
}

function main(): void {
  const args = process.argv.slice(2);
  const saveAt = args.indexOf("--save");
  if (saveAt >= 0) {
    const har = args[saveAt + 1];
    if (!har) fail("--save needs a HAR path");
    saveFixtures(har);
    return;
  }
  const oursAt = args.indexOf("--ours");
  const bodies =
    oursAt >= 0
      ? runnerBodies(args[oursAt + 1] ?? fail("--ours needs a HAR path"))
      : builtBodies();

  const pairs: Array<[string, JsonValue, JsonValue]> = [
    ["agent", bodies.agent, readFixture(AGENT_FIXTURE)],
    ["search", bodies.search, readFixture(SEARCH_FIXTURE)],
  ];
  let fatal = 0;
  for (const [label, ours, agy] of pairs) {
    const differences = diffBodies(normalize(ours), normalize(agy));
    const structural = differences.filter((difference) => !INFO_PATHS.has(difference.path));
    const informational = differences.filter((difference) => INFO_PATHS.has(difference.path));
    const drift = structural.filter((difference) => !ACCEPTED.has(difference.path));
    console.log(
      `\n${label}: ${drift.length === 0 ? "matches" : `${drift.length} difference(s)`}`,
    );
    for (const difference of drift) report("DIFF", difference);
    for (const difference of structural) {
      const reason = ACCEPTED.get(difference.path);
      if (reason) report("known", difference, reason);
    }
    for (const difference of informational) report("info", difference);
    fatal += drift.length;
  }
  if (fatal > 0) {
    console.log(`\n${fatal} structural difference(s): our bodies do not match the captured CLI.`);
    process.exit(1);
  }
  console.log("\nno unexplained difference from the captured CLI");
}

function report(kind: string, difference: Difference, reason?: string): void {
  console.log(`  ${kind} ${difference.path}`);
  console.log(`       ours: ${short(difference.ours)}`);
  console.log(`       agy:  ${short(difference.agy)}`);
  if (reason) console.log(`       why:  ${reason}`);
}

function short(value: JsonValue): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

// ---------------------------------------------------------------- our bodies

const model = {
  id: "gemini-4-hydrogen",
  name: "Gemini 4 Hydrogen",
  api: "antigravity",
  provider: "antigravity",
  baseUrl: "",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 262_144,
  // SAFETY: buildRequest reads only the fields set above from the model; the rest of
  // pi's Model surface (headers, compat flags) never reaches the body under test.
} as unknown as Model<Api>;

const TOOLS = [
  { name: "read", description: "Read a file.", parameters: { type: "object" as const } },
  { name: "bash", description: "Run a command.", parameters: { type: "object" as const } },
  { name: "google_search", description: "Search the web.", parameters: { type: "object" as const } },
].map((tool) => ({ ...tool, parameters: { ...tool.parameters, properties: {} } }));

function builtBodies(): { agent: JsonValue; search: JsonValue } {
  // SAFETY: buildRequest and buildSearchRequest accept a structural subset of pi's
  // Context; the fixture below supplies exactly the keys they read.
  const context = {
    systemPrompt: "You are a coding agent. Be concise.",
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
    tools: TOOLS,
  } as unknown as Context;
  const agent = buildRequest(
    model,
    context,
    "<project>",
    // A real turn carries pi's thinking level and agy always sends one, so building
    // with "off" would compare a configuration the CLI never produces.
    { reasoning: "medium" },
    "gemini-4-hydrogen-medium",
  );
  const search = buildSearchRequest({ query: "current Bitcoin price in USD" }, "gemini-3.5-flash-lite", "<project>");
  // SAFETY: the diff walks these bodies as generic JSON; their declared types carry
  // optional keys the walker tolerates.
  return { agent: agent as unknown as JsonValue, search: search as unknown as JsonValue };
}

// ------------------------------------------------------------- captured bodies

function runnerBodies(path: string): { agent: JsonValue; search: JsonValue } {
  const bodies = readHarBodies(path);
  const agent = bodies.find((body) => body.requestType !== "web_search");
  const search = bodies.find((body) => body.requestType === "web_search");
  if (!agent) fail(`${path}: no agent turn in the capture`);
  if (!search) fail(`${path}: no web_search turn in the capture`);
  return { agent, search };
}

function saveFixtures(path: string): void {
  const bodies = runnerBodies(path);
  mkdirSync(FIXTURE_DIR, { recursive: true });
  // Saved normalized: the fixture must carry the shape, not agy's prompt text or its
  // per-run ids. Normalization is idempotent, so comparing a saved fixture is safe.
  writeFileSync(AGENT_FIXTURE, `${JSON.stringify(normalize(bodies.agent), null, 2)}\n`);
  writeFileSync(SEARCH_FIXTURE, `${JSON.stringify(normalize(bodies.search), null, 2)}\n`);
  console.log(`wrote ${AGENT_FIXTURE} and ${SEARCH_FIXTURE}`);
}

function readFixture(path: string): JsonValue {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`missing fixture ${path}: capture an agy turn and run with --save <har>`);
  }
  return parseJson(text, path);
}

function readHarBodies(path: string): Json[] {
  const har = parseJson(readFileSync(path, "utf8"), path);
  const entries = isRecord(har) && isRecord(har.log) && Array.isArray(har.log.entries) ? har.log.entries : [];
  const bodies: Json[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || !isRecord(entry.request)) continue;
    const url = entry.request.url;
    // Search turns post to `:generateContent`, agent turns to `:streamGenerateContent`.
    if (typeof url !== "string" || !/generatecontent/i.test(url)) continue;
    const text = entry.request.postData;
    if (!isRecord(text) || typeof text.text !== "string" || !text.text.startsWith("{")) continue;
    const body = parseJson(text.text, path);
    if (isRecord(body)) bodies.push(body);
  }
  return bodies;
}

function parseJson(text: string, path: string): JsonValue {
  try {
    // SAFETY: JSON.parse returns a JsonValue by construction for any accepted input.
    return JSON.parse(text) as JsonValue;
  } catch {
    return fail(`${path}: not valid JSON`);
  }
}

// ------------------------------------------------------------- normalization

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const UUID_ANY = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Replace values that change on every run (ids, epochs, prompt text) with stable
 * placeholders, so what remains is the shape a server can compare.
 */
function normalize(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => normalize(item));
  if (!isRecord(value)) return typeof value === "string" ? normalizeString(value) : value;
  const out: Json = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = normalizeEntry(key, item);
  }
  return out;
}

function normalizeEntry(key: string, value: JsonValue): JsonValue {
  if (key === "sessionId") return "<session>";
  if (key === "requestId") return typeof value === "string" ? normalizeRequestId(value) : value;
  if (key === "labels") return normalizeLabels(value);
  if (key === "systemInstruction") return normalizeSystemInstruction(value);
  if (key === "contents") return normalizeContents(value);
  if (key === "text") return "<text>";
  return normalize(value);
}

function normalizeString(value: string): string {
  if (UUID_ANY.test(value)) return value.replace(UUID, "<uuid>");
  return value;
}

function normalizeRequestId(value: string): string {
  return value.replace(UUID, "<uuid>").replace(/\/(\d{13})\//, "/<epoch>/");
}

function normalizeLabels(value: JsonValue): JsonValue {
  if (!isRecord(value)) return value;
  const out: Json = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") {
      out[key] = normalize(item);
      continue;
    }
    if (key === "cascade_id" || key === "root_cascade_id") out[key] = "<uuid>";
    else if (key === "trajectory_id") out[key] = "<uuid>";
    else if (key === "request_id") out[key] = normalizeRequestId(item);
    else out[key] = item;
  }
  return out;
}

/**
 * The prompt is client-specific, but its section skeleton is not: reduce each part
 * to its tag list so a wrong section, a missing section, or a wrong order shows up
 * as a structural difference instead of hiding behind a length marker. A part with
 * no tags is reduced to its length, and every reduction keeps the same single key
 * so the diff reports sections rather than the shape of this function's output.
 */
function normalizeSystemInstruction(value: JsonValue): JsonValue {
  if (!isRecord(value) || !Array.isArray(value.parts)) return normalize(value);
  const normalized = value.parts.map((part) => {
    const text = isRecord(part) ? part.text : undefined;
    if (typeof text !== "string") return { text: "<part>" };
    const sections = [...text.matchAll(/^<([a-z_]+)>$/gm)].map((match) => match[1]!);
    return { text: sections.length > 0 ? `<sections:${sections.join(",")}>` : `<system-prompt:${text.length}>` };
  });
  return { ...value, parts: normalized };
}

/** A part already reduced to its field-name signature stays as it is. */
function normalizeContents(value: JsonValue): JsonValue {
  if (!Array.isArray(value)) return normalize(value);
  return value.map((turn) => {
    const record = isRecord(turn) ? turn : {};
    const parts = Array.isArray(record.parts) ? record.parts : [];
    return {
      role: record.role ?? null,
      parts: parts.map((part) => {
        if (typeof part === "string") return part;
        return Object.keys(isRecord(part) ? part : {}).sort(compareStrings).join("+");
      }),
    };
  });
}

// ---------------------------------------------------------------------- diff

function diffBodies(ours: JsonValue, agy: JsonValue): Difference[] {
  const differences: Difference[] = [];
  walk("", ours, agy, differences);
  return differences;
}

function walk(path: string, ours: JsonValue, agy: JsonValue, out: Difference[]): void {
  if (Array.isArray(ours) && Array.isArray(agy)) {
    if (ours.length !== agy.length) {
      out.push({ path: `${path}.length`, ours: ours.length, agy: agy.length });
    }
    for (let index = 0; index < Math.min(ours.length, agy.length); index += 1) {
      walk(`${path}[${index}]`, ours[index], agy[index], out);
    }
    return;
  }
  if (isRecord(ours) && isRecord(agy)) {
    const oursKeys = Object.keys(ours);
    const agyKeys = Object.keys(agy);
    if (oursKeys.join(",") !== agyKeys.join(",")) {
      out.push({ path: `${path}.keys`, ours: oursKeys, agy: agyKeys });
    }
    for (const key of oursKeys) {
      if (!(key in agy)) continue;
      walk(path ? `${path}.${key}` : key, ours[key], agy[key], out);
    }
    return;
  }
  if (JSON.stringify(ours) !== JSON.stringify(agy)) {
    out.push({ path, ours, agy });
  }
}

function isRecord(value: JsonValue): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

main();
