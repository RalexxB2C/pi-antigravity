import { createHash } from "node:crypto";
import { getModelEnum } from "../models/models.js";
import { isSubagentTurn } from "../stream/agy-tool-facade.js";

export function antigravityEnv(name: string): string | undefined {
  return process.env[`ANTIGRAVITY_${name}`] || process.env[`NOAGY_${name}`];
}

/**
 * Whether a model-facing extra tool (`google_search`, `read_url_content`,
 * `generate_image`) is registered. `ANTIGRAVITY_NO_EXTRA_TOOLS=1` disables all of them;
 * `ANTIGRAVITY_NO_SEARCH_TOOL=1`, `ANTIGRAVITY_NO_FETCH_TOOL=1`, and
 * `ANTIGRAVITY_NO_IMAGE_TOOL=1` disable one, e.g. to avoid clashing with another provider.
 */
export function isExtraToolEnabled(tool: "SEARCH" | "IMAGE" | "FETCH"): boolean {
  return antigravityEnv("NO_EXTRA_TOOLS") !== "1" && antigravityEnv(`NO_${tool}_TOOL`) !== "1";
}

/**
 * Defer extra tools when `ANTIGRAVITY_DEFER_TOOLS=1`.
 */
export function extraToolExposure(): { exposure?: "deferred" } {
  return antigravityEnv("DEFER_TOOLS") === "1" ? { exposure: "deferred" } : {};
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export function sanitizeText(text: unknown): string {
  const str = String(text ?? "");
  // SAFETY: `String.prototype.toWellFormed` is newer than the target lib types, so the
  // method is probed dynamically; a missing method is handled by the typeof guard below.
  const toWellFormed = (str as unknown as { toWellFormed?: () => string }).toWellFormed;
  if (typeof toWellFormed === "function") {
    return toWellFormed.call(str);
  }
  return str.replace(
    /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/g,
    "\uFFFD",
  );
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function nowRequestId(): string {
  return antigravityRequestEnvelope("unknown", false).requestId;
}

/** Deterministic RFC 4122 v5 UUID from seed (survives restarts for the same session seed). */
export function stableUuid(seed: string): string {
  const bytes = createHash("sha1").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type AntigravityEnvelopeOptions = {
  isClaude?: boolean;
  isNonGemini?: boolean;
  step?: number;
  lastStepIndex?: string;
  requestIndex?: number;
  userTurnIndex?: number;
  trajectoryId?: string;
  conversationId?: string;
  sessionId?: string;
};

/**
 * Signed int64 session ID: deterministic for nonempty seeds, random otherwise.
 *
 * agy writes these digits unquoted, but the endpoint's proto declares
 * `request.session_id` as TYPE_STRING and answers a bare number with
 * `Invalid value at 'request.session_id' (TYPE_STRING)`, so this client sends
 * the decimal quoted.
 */
export function toInt64SessionId(seed?: string): string {
  if (seed?.trim()) {
    const s = seed.trim();
    if (/^-?\d+$/.test(s)) {
      const value = BigInt(s);
      if (value >= -(1n << 63n) && value <= (1n << 63n) - 1n) return s;
    }
    const hash = createHash("sha256").update(`antigravity:session:${s}`).digest();
    return String(new DataView(hash.buffer, hash.byteOffset, 8).getBigInt64(0, true));
  }
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return String(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0, true));
}

const sessionTrajectoryMap = new Map<
  string,
  { conversationId: string; trajectoryId: string; sessionId: string }
>();

/**
 * Resolve deterministic IDs from an explicit session ID or the first message's seed.
 * The fallback uses role, timestamp, and a 64-character content prefix: separate or
 * forked histories can alias, and compaction can change the seed. No cache behavior is guaranteed.
 */
export function resolveSessionTrajectory(
  context?: {
    messages?: Array<{ role?: string; timestamp?: number; content?: unknown }>;
  },
  sessionId?: string,
): { conversationId: string; trajectoryId: string; sessionId: string } {
  if (sessionId?.trim()) {
    const seed = `session:${sessionId.trim()}`;
    let entry = sessionTrajectoryMap.get(seed);
    if (!entry) {
      entry = {
        conversationId: stableUuid(`antigravity:conv:${seed}`),
        trajectoryId: stableUuid(`antigravity:traj:${seed}`),
        sessionId: toInt64SessionId(sessionId),
      };
      sessionTrajectoryMap.set(seed, entry);
      if (sessionTrajectoryMap.size > 64) {
        const oldestKey = sessionTrajectoryMap.keys().next().value;
        if (oldestKey !== undefined) sessionTrajectoryMap.delete(oldestKey);
      }
    }
    return entry;
  }

  const firstMsg = context?.messages?.[0];
  if (!firstMsg) {
    return {
      conversationId: crypto.randomUUID(),
      trajectoryId: crypto.randomUUID(),
      sessionId: toInt64SessionId(),
    };
  }
  const contentSeed =
    typeof firstMsg.content === "string"
      ? firstMsg.content.slice(0, 64)
      : Array.isArray(firstMsg.content)
        ? JSON.stringify(firstMsg.content[0] ?? "").slice(0, 64)
        : "";
  const seed = `${firstMsg.role || "user"}:${firstMsg.timestamp || ""}:${contentSeed}`;
  let entry = sessionTrajectoryMap.get(seed);
  if (!entry) {
    entry = {
      conversationId: stableUuid(`antigravity:conv:${seed}`),
      trajectoryId: stableUuid(`antigravity:traj:${seed}`),
      sessionId: toInt64SessionId(seed),
    };
    sessionTrajectoryMap.set(seed, entry);
    if (sessionTrajectoryMap.size > 64) {
      const oldestKey = sessionTrajectoryMap.keys().next().value;
      if (oldestKey !== undefined) sessionTrajectoryMap.delete(oldestKey);
    }
  }
  return entry;
}

export function clearSessionTrajectoryMap(): void {
  sessionTrajectoryMap.clear();
}

/**
 * Build request metadata and model labels from legacy Claude flags or envelope options.
 * Supplied IDs are forwarded; absent IDs are generated. Execution labels appear after step 1.
 */
export function antigravityRequestEnvelope(
  wireModelId: string,
  optionsOrIsClaude: boolean | AntigravityEnvelopeOptions = false,
): { requestId: string; sessionId: string; labels: Record<string, string> } {
  const options: AntigravityEnvelopeOptions =
    typeof optionsOrIsClaude === "boolean" ? { isClaude: optionsOrIsClaude } : optionsOrIsClaude;

  const isClaude = Boolean(options.isClaude);
  const isNonGemini = Boolean(options.isNonGemini || isClaude);
  const step = Math.max(1, options.step ?? 1);
  const lastStepIndex = options.lastStepIndex ?? String(Math.max(0, step - 1));
  const requestIndex = options.requestIndex ?? options.userTurnIndex ?? Math.max(0, step - 1);
  const agentId = options.conversationId || crypto.randomUUID();
  const trajectoryId = options.trajectoryId || crypto.randomUUID();
  const sessionId = options.sessionId || toInt64SessionId();

  const claudeLabel = isClaude ? "true" : "false";
  const nonGeminiLabel = isNonGemini ? "true" : "false";

  const labels: Record<string, string> = {
    cascade_id: agentId,
    last_step_index: lastStepIndex,
    request_id: `${trajectoryId}-${requestIndex}`,
    root_cascade_id: agentId,
    trajectory_id: trajectoryId,
    trajectory_source: "CORTEX_TRAJECTORY_SOURCE_CLI",
    used_claude: claudeLabel,
    used_claude_conservative: claudeLabel,
    used_non_gemini_model: nonGeminiLabel,
  };

  const modelEnum = getModelEnum(wireModelId);
  if (modelEnum) {
    labels.model_enum = modelEnum;
  }

  // A captured child turn carries two labels a parent never sends: `subagent_type`
  // and the caller's own cascade id. `parent_cascade_id` is not available here — a Pi
  // child runs as a separate process and carries no identifier of its caller — and a
  // fabricated id would misattribute the turn, so only the type is added.
  if (isSubagentTurn()) {
    labels.subagent_type = "self";
  }

  // agy never sends last_execution_id: the captured turns at step 0, 2 and 4
  // all carry the same nine labels, so an extra key here is a wire difference.

  return {
    requestId: `agent/${agentId}/${Date.now()}/${trajectoryId}/${step}`,
    sessionId,
    labels: sortObjectKeys(labels),
  };
}

/**
 * agy encodes `labels` as a Go map, so its keys reach the wire in sorted order.
 * Key order carries no meaning, but the body is compared byte for byte.
 */
export function sortObjectKeys<T extends Record<string, string>>(value: T): T {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = value[key];
  return sorted as T;
}

/**
 * Local wall-clock time as an ISO 8601 stamp with an explicit offset, e.g.
 * `2026-11-30T22:37:02+01:00`. The CLI sends this in the user turn's metadata
 * envelope, and a `Z` stamp would name a different instant on a non-UTC host.
 */
export function localIsoTimestamp(date: Date = new Date()): string {
  const pad = (value: number): string => String(Math.floor(value)).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes < 0 ? "-" : "+";
  const absolute = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(absolute / 60)}:${pad(absolute % 60)}`
  );
}

/** Field order of the CLI's `request` object, read from a captured CLI request. */
const AGY_REQUEST_KEY_ORDER = [
  "contents",
  "systemInstruction",
  "tools",
  "labels",
  "generationConfig",
  "sessionId",
] as const;

/**
 * Reorder request keys into the CLI's field order. A Go client emits the same
 * order on every request, so a different order is a client fingerprint.
 */
export function orderRequestKeys<T extends object>(request: T): T {
  const source = request as Record<string, unknown>;
  const ordered: Record<string, unknown> = {};
  for (const key of AGY_REQUEST_KEY_ORDER) {
    if (source[key] !== undefined) ordered[key] = source[key];
  }
  for (const key of Object.keys(source)) {
    if (!(key in ordered)) ordered[key] = source[key];
  }
  return ordered as T;
}
