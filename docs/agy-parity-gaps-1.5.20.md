# Upstream parity gaps: what pi-antigravity still does differently from agy 1.5.20

Measured on 2026-11-30 against `agy --version` = 1.5.20, on branch `main` at `292937b`.
Three headless CLI sessions were captured through mitmproxy (agent, web search, subagent),
the extension's own request bodies were rebuilt in-process and diffed against those
captures, and the remaining hypotheses were tested against the live backend with
`v1internal:streamGenerateContent` / `:generateContent`. Every claim below names its
primary source: a HAR entry, a fixture, a probe result, or a line of this repository.

Already closed and not re-opened here: the 13-section parent system prompt, the
`subagent_type: "self"` child prompt shape, and `scripts/compare-agy-body.ts`. The tool
declarations and the search turn are also closed: all 15 shared declarations are
byte-identical, and `src/search/search.ts` reproduces agy's 676-byte `web_search` body
field for field.

## Goal

Answer one question with evidence rather than intuition: where does this extension still
diverge from the official CLI on the wire, and which of those divergences are real
breakages rather than fingerprints. The output is a shortlist of places where the next
bug is most likely, each with a check that would catch it.

## Confirmed behavior

| Area                      | agy 1.5.20                         | pi-antigravity                                 | Verdict                    |
| ------------------------- | ---------------------------------- | ---------------------------------------------- | -------------------------- |
| Model picker              | 10 runtime ids                     | 7 public models from 29 advertised runtime ids | grouping, not loss         |
| `sessionId` type          | JSON string                        | JSON string                                    | aligned                    |
| `sessionId` required      | no                                 | always sent                                    | tolerated                  |
| `functionResponse` role   | `model` turn                       | `user` turn                                    | tolerated                  |
| `functionCall.id`         | always                             | only Claude / GPT-OSS                          | tolerated                  |
| `last_step_index`         | counts each functionCall part      | `contents.length - 1`                          | diverges on parallel calls |
| `last_execution_id` label | sent after a subagent returns      | never sent                                     | diverges                   |
| `agent_monitoring` judge  | 1-2 requests per pending tool call | never sent                                     | policy only                |
| `systemInstruction` size  | 42,696 chars                       | 134,698 chars on this machine                  | cost, not a limit          |
| Tool declaration schemas  | 15                                 | 18, the 15 identical + 3 MCP carriers          | known/accepted             |
| Search body               | 676 bytes, `generateContent`       | same shape, `urlContext` when URLs given       | aligned                    |
| Page fetch                | direct `GET`                       | `v1internal:rewriteUri` + trawler cache        | ours-only path             |

Live probes against `daily-cloudcode-pa.googleapis.com` with the active account
(project `aicode-consumers`), agy-shaped bodies except where noted:

| Probe                                                      | Result                                             |
| ---------------------------------------------------------- | -------------------------------------------------- |
| Baseline agy-shaped body                                   | 200                                                |
| `sessionId` as JSON number                                 | 400 `INVALID_ARGUMENT ... (TYPE_STRING)`           |
| No `sessionId`                                             | 200                                                |
| Unknown tool declaration, never called                     | 200                                                |
| Child labels without `parent_cascade_id`                   | 200                                                |
| `functionResponse` in `user` role, real signature          | 200                                                |
| `functionResponse` in `model` role, real signature         | 200                                                |
| `functionCall` without `thoughtSignature`                  | 400 `Function call is missing a thought_signature` |
| 1,000,000-char `systemInstruction`                         | 200 (8.1 s)                                        |
| 4,500,000-char `systemInstruction`                         | 200 (23.3 s)                                       |
| 30 tool declarations                                       | 200                                                |
| Unsuffixed `gemini-3.8-flash` / `gemini-4-hydrogen-tiered` | 404 `NOT_FOUND`                                    |
| Every suffixed id the catalog routes to                    | 200                                                |

## Scope

The six questions this audit was asked to settle.

### 1. Where models and tiers are lost

They are not lost. `agy models` prints 10 rows because it prints **runtime** ids; pi
prints **public** models and groups tiers into thinking levels. `fetchAvailableModels`
on the daily endpoint advertises 29 runtime ids and 13 recommended ids; the catalog
builder turns those into 7 public models:

| Public model               | Runtime ids                          | Levels                |
| -------------------------- | ------------------------------------ | --------------------- |
| `gemini-4-hydrogen`        | `-low`, `-medium`, `-high`, `-xhigh` | low/medium/high/xhigh |
| `gemini-4-hydrogen-sonar`  | `-sonar`                             | high only             |
| `gemini-4-hydrogen-tiered` | `-tiered-high`, `-tiered-xhigh`      | high/xhigh            |
| `gemini-3.8-flash`         | `-low`, `-medium`, `-high`           | low/medium/high       |
| `claude-opus-4-6`          | `claude-opus-4-6-thinking`           | high only             |
| `claude-sonnet-4-6`        | `claude-sonnet-4-6`                  | high only             |
| `gpt-oss-120b`             | `-medium`                            | medium only           |

pi therefore exposes a **superset** of runtime ids with fewer picker rows, plus two
models the agy picker omits (`-sonar`, `-tiered`). `gemini-3.8-flash-tiered` is
advertised and surfaced by neither client.

What is genuinely fragile is the _resolution_: an unsuffixed public id is never a valid
runtime id for the hydrogen and 3.8-flash families (both return 404), so any path that
fails to resolve the effort suffix surfaces as "model unavailable" instead of degrading.
That includes the endpoint walk, because the production endpoint advertises 20 ids and
**no hydrogen, sonar or tiered** at all — only 3.8-flash, both Claude models and
gpt-oss.

### 2. Request kinds and endpoints

agy sends three request kinds we do or do not send:

- `requestType: "agent"` on `:streamGenerateContent` — we match the envelope.
- `requestType: "web_search"` on `:generateContent` — we match it byte for byte.
- `requestType: "agent_monitoring"` — **we never send it**. agy issues one or two
  safety-rater calls per pending tool call, with `requestId: "agent_monitoring/<uuid>"`,
  only `contents` + `generationConfig` inside `request`, and a prompt built from
  `<JETSKI_TRAJECTORY>`, `<PENDING_TOOL_CALL>` and `<REVIEW_RUBRIC>`. Observed raters:
  `gemini-3.5-flash-lite` at `MINIMAL` and `gemini-4-hydrogen-sonar` at `LOW`. It is a
  client-side policy gate, not a server requirement: our probes call tools without it
  and the server never complains. Its real cost is that agy pays two extra model calls
  per tool step.

agy also calls seven control endpoints we never touch: `loadCodeAssist` (three times per
session), `fetchAvailableModels`, `fetchAdminControls`, `fetchUserInfo`,
`retrieveUserQuotaSummary`, `listExperiments`, and
`GET aicode.googleapis.com/v1alpha:fetchConfig` (136 KB of experiment flags, fetched
twice). It writes `writeTrajectoryAcls`, posts telemetry to `play.googleapis.com/log`,
and checks its own update from GitHub on startup.

Conversely, we send `v1internal:rewriteUri` and `v1internal:fetchFromTrawlerCache` for
page fetches; agy simply issues a direct `GET https://example.com/`. Our path is
ours-only and unverified against the CLI.

`fetchConfig` is worth reading once for what it says about intended behavior:
`enable-model-capacity-exhausted-retries: true`, `rules-token-budget: 20000`,
`tool-output-max-bytes: 10240`, `max-tokens-per-step: 16384`,
`enable-prompt-cache-keep-alive: false`, `mcp-lazy-load-tools: true`,
`send-subagent-initial-prompt-as-message: true`, `enable-subagent-user-messaging: false`,
`permission-v2: true`, `disable-loop-detection: true`.

### 3. Fields inside `request`

Aligned: envelope key order, `requestId` shape, `request_id` label, `trajectory_source`,
`used_*` labels, `model_enum`, `sessionId` as a string, `generationConfig` order
(`maxOutputTokens` then `thinkingConfig`), no temperature, no safety settings, and
`thinkingConfig {includeThoughts: true, thinkingLevel}`.

Different, and visible only with a real tool result in `contents`:

- **`functionResponse` role.** agy keeps each tool cycle as separate `model` turns:
  `[user, model(call), model(resp), model(call, call), model(resp, resp)]`. We append
  responses as `user` turns (`src/stream/stream.ts:548`). Replaying a captured
  signature in either role returns 200, so this is a fingerprint, not a fault.
- **`last_step_index` and the step in `requestId`.** agy counts each `functionCall`
  part as a step:

  ```text
  last_step_index = contents.length - 1 + Σ max(0, callParts(turn) - 1)
  ```

  cap1 request 3 (`contents` 5, one turn with two calls) sends `last_step_index: "5"`
  and `requestId .../6`; we send `"4"` and `.../5`. cap2 request 2 sends `"3"` / `.../4`;
  we send `"2"` / `.../3`. Single-call turns agree, which is why the existing compare
  tool, built on step-1 bodies, reports a match.

- **`last_execution_id`.** cap3's third parent request carries
  `last_execution_id: "<child execution uuid>"` alongside the usual nine labels. Our
  `src/utils/util.ts:225` states that agy never sends it, and that comment is wrong.
- **`subagent_type`.** We always send `"self"`. agy sends the typed value of the
  spawned agent (`"research"`), and a typed child gets a different surface: 31,244-char
  prompt with 6 sections and 6 declarations (`read_file, search_web, run_command,
send_message, schedule, manage_task`) instead of 15. The fixture child
  (`subagent-body.json`) is a `"self"` child, which is why the 15 declarations hold.
- **`parent_cascade_id`.** agy sends the parent's cascade id on child turns. We cannot:
  a Pi child is a separate process with no caller id, and the server does not enforce it
  (probe E). Worth keeping as a known, documented gap.

### 4. Server behavior never tested before

Probes A-K above close this: the server does not validate declaration names, does not
enforce `parent_cascade_id`, does not require `sessionId`, tolerates either role for
function responses and either presence of `functionCall.id`, has no declaration cap at
30, and imposes no prompt-size rejection up to 4.5M characters. The one hard rule found
is that a `functionCall` replayed without a valid `thoughtSignature` is rejected with
400 — which our code already avoids by dropping or rewriting unsigned calls.

### 5. Fragility and cost

- **Prompt per turn.** agy's parent prompt is 42,696 chars (~10.7k tokens), of which
  `skills` is 25,164 (59%). It is resent unchanged on every step; cap1 made three
  requests with the same instruction. Our prompt on this machine is 134,698 chars
  (~33.7k tokens) for one turn, with `skills` 39,306, `guidelines` 33,972 and
  `identity` 31,818. At three steps that is roughly 100k input tokens before any
  conversation content.
- **`systemPromptAsUser` fallback.** On a generic `RESOURCE_EXHAUSTED` the stream
  retries with the entire system prompt inlined as the first user turn: no
  `systemInstruction`, one `contents` entry, `maxOutputTokens: 8192`, and a nested
  `<USER_REQUEST>` inside the prompt. agy never sends this shape and the compare tool
  never sees it. It also fires for dead or unknown models, so a wrong model id costs a
  full prompt re-send before failing.
- **Endpoint walk.** daily first, then `cloudcode-pa`. Hydrogen, sonar and tiered exist
  only on daily. A hydrogen turn that lands on prod after a 429 gets a 404, which the
  walk treats as "try the next candidate", and the user-visible text becomes a model
  error rather than an endpoint error.
- **Account failover** (`src/auth/accounts.ts`) is correct but off by default
  (`ANTIGRAVITY_ACCOUNT_FAILOVER`). With one account, a quota 429 ends the turn. The
  account wall is detected by `/Quota reached\./i`, which matches both the per-account
  and the per-model quota branches, so failover also triggers on model-level capacity
  exhaustion — the case where switching accounts does not help.
- **Retry ladder.** `capacityBackoffSchedule` defaults to `[3s, 8s, 15s, 25s, 40s]`
  with ±10% jitter; `preferredCapacityRoutes` is evicted on any failure; the sibling
  splice caps at four candidates.

## Narrow spots

Three places where the next bug is most likely, each with a check that catches it.

1. **`last_step_index` under parallel tool calls. — FIXED in `dc85160`.**
   `buildRequest` derived both values from `contents.length`, but agy adds one step per
   extra `functionCall` part, so every turn that issued two tools at once was off by one
   per extra call. `countToolCallSteps()` now supplies the overflow, `scripts/
test-request-steps.ts` pins the helper plus a parallel and a single-call turn, and a
   captured turn with two parallel `bash` calls on the installed copy sent
   `last_step_index 3` / `requestId …/4` for `contents 3`, `callsPerTurn [0,2,0]` — agy's
   numbers, where the old formula sent 2 and 3. `compare-agy-body.ts` still has no
   multi-tool fixture, so the wire comparison cannot see this class of drift on its own.

2. **The `systemPromptAsUser` fallback.**
   It is triggered by `isGenericResourceExhausted`, which includes "model unavailable",
   and it replaces the entire 33k-token prompt with a user turn agy never sends. A
   resolution failure for an unsuffixed id therefore costs a full prompt and still
   fails.
   _Check:_ assert the fallback body has no `systemInstruction`, exactly one user turn,
   and that it only fires for capacity 429s; add the body as a fixture so the compare
   tool sees it.

3. **Endpoint/model divergence.**
   The catalog unions both endpoints, so hydrogen is offered even when the next request
   may be served by `cloudcode-pa`, which does not have it. The 404 is then reported as
   a model error.
   _Check:_ stub the production catalog (4 public models) and assert the walk never
   sends a hydrogen, sonar or tiered id to `cloudcode-pa`, or that the error names the
   endpoint/model mismatch instead of "model unavailable".

## Non-goals / constraints

- Do not add `agent_monitoring` to match agy. It is a client-side safety gate; sending
  it would double model calls per tool step without a server requirement.
- Do not chase `functionResponse` role or `functionCall.id` parity. Both are tolerated
  and both probes returned 200.
- Do not fabricate `parent_cascade_id`. The server does not enforce it and a wrong id
  misattributes the turn.
- Do not port the control-endpoint set. `fetchConfig` and `listExperiments` are
  experiment plumbing, not request semantics.
- Do not change the prompt shape; the 13/14-section layout is closed.

## Suggested shape

- `src/stream/stream.ts`: compute the step from content parts, not turn count, in one
  helper used by `buildRequest`.
- `src/utils/util.ts`: delete the incorrect `last_execution_id` comment; emit the label
  when a subagent result is in context, or record explicitly why it stays absent.
- `src/stream/stream.ts`: narrow the fallback trigger to capacity-only 429s and log the
  inlined-prompt path once per turn.
- `src/models/grouping.ts` or `src/client/client.ts`: carry per-endpoint availability so
  the walk can skip candidates the current endpoint does not advertise.
- `scripts/compare-agy-body.ts`: add multi-tool and fallback fixtures.

## Acceptance criteria

- **Step parity.** A two-tool turn produces `last_step_index` and `requestId` step equal
  to agy's for the same `contents`.
- **Fallback scope.** A generic capacity 429 triggers the inlined prompt at most once
  per turn; a 404 or unknown model never does.
- **Endpoint honesty.** A hydrogen request never reaches `cloudcode-pa`, or the failure
  names the endpoint.
- **Label accuracy.** The `last_execution_id` comment matches observed behavior.
- **No wire regressions.** `scripts/compare-agy-body.ts` still reports no unexplained
  difference for agent, search and subagent bodies.

## Implementation notes

- Captures: three `agy` headless sessions through mitmproxy on port 8099
  (`--set hardump=agy.har`), prompts for a directory listing, a web search plus page
  fetch, and a subagent delegation. Request bodies live under `request`; prompts under
  `request.systemInstruction.parts[].text`.
- Rebuild our body with `buildRequest` from a three-message context and diff with
  `JSON.stringify`; the 15 shared declarations match exactly.
- Probes used the active account from `~/.pi/agent/antigravity-accounts.json` and kept
  `maxOutputTokens` small.
- The unsuffixed-id 404s were observed on `:streamGenerateContent`; the same ids are
  absent from the production catalog entirely.

## Related

- `docs/UPSTREAM_DYNAMIC_MODEL_DISCOVERY.md` — catalog discovery and grouping design.
- `docs/release-0.12.0-audit.md` — earlier executed-validation audit.
- `scripts/fixtures/agy/README.md` — fixture provenance and the child-turn table.
- `scripts/compare-agy-body.ts` — body comparison and its accepted differences.
- `scripts/probe-model-discovery.mjs` — read-only live catalog probe.

## Verified independently by the lead (2026-11-30, after this report)

Three claims were re-measured from fresh mitmproxy captures of `agy 1.5.20`
(`--dangerously-skip-permissions --output-format json`), each in a scratch directory:

1. **`last_execution_id` — confirmed.** A prompt that made agy spawn a typed child
   produced a parent turn with `contents` 5, `last_step_index` "4", and
   `last_execution_id: "d2de607a-…"` once the child had returned. The comment at
   `src/utils/util.ts:225` ("agy never sends last_execution_id") is contradicted by the
   wire; its evidence (steps 0, 2 and 4 carrying nine labels) came from turns taken
   before any subagent existed.
2. **Typed children are a different surface — confirmed.** `subagent_type: "research"`
   sends 32,432 chars in **6** sections, in an order that shares nothing with the parent
   (`user_information, skills, subagent_reminder, messaging, artifacts, user_rules`),
   and declares **6** tools (`read_file, search_web, run_command, send_message,
schedule, manage_task`). The 15-declaration child in
   `scripts/fixtures/agy/subagent-body.json` is a `"self"` child, so both observations
   are correct. We always send `"self"`, which matches a Pi child being a generic clone.
3. **`<user_rules>` is a section we never emit — new gap.** A parent turn whose working
   directory has an `AGENTS.md` sends **14** sections, inserting `user_rules` between
   `skills` and `user_information`, opening with "The following are user-defined rules
   that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over
   any other instructions." The same prompt in a directory with no rules file sends 13.
   The in-repo capture is 43,884 chars against 39,950 in the rules-free one, and the
   workspace `AGENTS.md` is 3,402 bytes.

   Consequences: the "13/14-section prompt layout is closed" line above is only half
   true (13 without rules, 14 with), and our prompt puts project instructions inside
   `user_information` instead of a dedicated `user_rules` section. The existing fixture
   cannot see this, because it was captured in a directory without a rules file.

_Check:_ assert that `AGY_PROMPT_ORDER` carries `user_rules` and that a project-rules
input lands there rather than in `user_information`; refresh the agent fixture from a
capture whose cwd holds an `AGENTS.md`.
