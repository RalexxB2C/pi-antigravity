# Regression audit: round 2 working tree

Audit of the uncommitted round-2 changes against HEAD `6a60df3`. Nothing was committed,
pushed or installed from disk. The extension was loaded from this checkout by a scratch
Pi agent dir only (`/tmp/pa-verify/agent`), which is the harness the verify skill
prescribes and leaves the user's Pi untouched.

## Verdict

The working tree does not break the extension. A real headless Pi turn sends the masked
declarations, the `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` envelope, and claude's
`thinkingBudget: 1024`, the backend accepts all three, and a tool call round-trips. A
second turn whose history holds a `run_command` call that the mask no longer declares is
also accepted, so the Tool facade can shrink the declared set between turns without
breaking replay.

Three findings are risky, all narrow and none observed failing: the `manage_task` gate,
the `subagent` stop replay name, and the cost of putting HTTP 500 on the whole Capacity
ladder. Eight are cosmetic, most of them replay fidelity for names whose Pi tools are not
installed here.

## What was exercised

| Drive                                                       | Result                          |
| ----------------------------------------------------------- | ------------------------------- |
| `corepack yarn check` (env cleared)                         | pass                            |
| `corepack yarn verify:routing`                              | pass, 596 assertions            |
| `node scripts/run-ts.mjs scripts/compare-agy-body.ts`       | exit 1, identical to HEAD       |
| `corepack yarn install --immutable`                         | pass, cross-spawn 7.1.2 linked  |
| Real `pi -p` turn, `gemini-4-hydrogen`, tool call           | pass, `stop`                    |
| Real `pi -p` resume, `-t read`, history holds `run_command` | pass, `stop`                    |
| Real `pi -p` turn, `claude-sonnet-4-6`                      | capacity refusal, body captured |

Every `pi` invocation ran with `PI_SUBAGENT_CHILD`, `PI_SUBAGENT_PARENT_SESSION`,
`PI_SUBAGENT_RUNNER_PID`, `PI_SESSION_FILE` and `PI_INTERCOM_SESSION_ID` unset; the first
two matter, see C7.

Requests were captured with `scripts/capture-body.py` under `mitmdump` on port 8097, the
same addon the repo already ships, so each body below is the wire, not a rebuild.

## Broken

None.

## Risky

### R1. `manage_task` is declared on either tool but translated to one

`src/stream/agy-tool-facade.ts:102` declares `manage_task` when `tmux_run` **or**
`tmux_jobs` is present; `src/stream/agy-tool-facade.ts:86` then routes
`Action: "send_input"` to `tmux_run` and everything else to `tmux_jobs`.

What breaks: an installation with only `tmux_jobs` declares `manage_task`, the model calls
`{Action: "send_input"}`, and Pi receives a call for `tmux_run`, a tool that is not on the
request. The model gets a tool error for a tool the prompt told it it has — the dead end
ADR 1 exists to remove. The mirror case is `tmux_run` alone with a `status` call.

Evidence: `servedAgyToolNames(["tmux_jobs"])` returns `["manage_task","call_mcp_tool"]`,
and `toPiCall("manage_task", {Action: "send_input", TaskId: "j", Input: "ls"})` returns
`{name: "tmux_run", args: {name: "j", command: "ls"}}`. The OR gate is asserted as intended
in `scripts/test-agy-tool-facade.ts` (`testDeclarationMaskFollowsTheToolList`), and no
test pairs the gate with the translation.

Smallest fix: require both tools in `SERVED_BY.manage_task` (`["tmux_run", "tmux_jobs"]`
with `every`), or keep `some` and return `undefined` from `PI_NAME_BY_ARGS.manage_task`
when the chosen target is absent.

Source: `node_modules/@earendil-works/pi-agent-core/dist/agent-loop.js:562` — the loop never
rejects for an unknown tool, it reports the failure to the model, which is one wasted turn
rather than a crash.

### R2. A `subagent` stop replays as `manage_subagents` with an `invoke_subagent` result

`src/stream/agy-tool-facade.ts:147` picks the wire name for a replayed call through
`AGY_NAME_BY_ARGS`, so a Pi `subagent` stop becomes `manage_subagents`. The matching
functionResponse is named by `src/stream/stream.ts:569` via `outgoingToolName`, which only
consults the static `AGY_BY_PI` map (`src/stream/agy-tool-facade.ts:121`) and therefore
says `invoke_subagent`.

What breaks: history renders as `functionCall: manage_subagents` followed by
`functionResponse: invoke_subagent`. Gemini pairs responses with calls by position, and a
mismatched name is not in the shape agy produces. Neither the model nor the backend has
been observed rejecting it, and the repair pass at `src/stream/stream.ts:602` only
synthesizes missing ids, so nothing fixes a wrong name.

Evidence: `toAgyCall("subagent", {action: "stop", id: "r1"})` returns
`{name: "manage_subagents", args: {Action: "kill", ConversationIds: ["r1"]}}`, while
`agyNameFor("subagent")` returns `invoke_subagent`.

Smallest fix: name the functionResponse through the same chooser, e.g. an
`outgoingToolNameFor(piName, args)` that consults `AGY_NAME_BY_ARGS` before `AGY_BY_PI`;
the tool result has no arguments, so carry the chosen wire name from the call to the
result, or accept the mismatch and record why.

Source: `src/stream/stream.ts:569`, `src/stream/agy-tool-facade.ts:121,147`.

### R3. HTTP 500 now walks the whole Capacity ladder on every endpoint

`src/stream/stream.ts:1715` adds a bare `status === 500` to `isCapacityFailure`, and
`src/stream/stream.ts:2653` retries while `capacityAttempt < capacityAttempts - 1` — five
extra attempts over `[4000, 8000, 15000, 25000, 40000]`
(`src/stream/stream.ts:1684`), per endpoint pass. A 500 that is deterministic (a project or
body the backend always rejects) therefore costs about two minutes before the real error
surfaces.

Evidence: this is the measured shape of the same code path today. One headless turn on
`gemini-3.8-flash` ended after `durationMs: 114217` with 40 captured bodies, one per
attempt per endpoint, before reporting the capacity refusal. The retry itself is
correct — the body is rebuilt per attempt with a new request id
(`src/stream/stream.ts:2379-2396`), the attempt count is clamped to 1..10
(`src/stream/stream.ts:1698-1702`), and the `continue` at `src/stream/stream.ts:2658`
happens before `output` is reset or any event is emitted, so a retry cannot double-emit
text or replay an already-streamed request.

The divergence is deliberate and recorded: the Oracle `capErr500` shows agy retrying once
after 4.0 s, and `docs/agy-parity-gaps-round2.md:205-208` states the ladder tries more than
once where the CLI gives up.

Smallest fix: none, if the latency is accepted. Otherwise gate 500 on a body that reads
like load (`/internal error|unavailable|backend/i`) and let everything else fail on the
first pass, which keeps `capErr500` honouring its single 4 s retry without adding 80 s to a
rejected request.

Source: `docs/agy-parity-gaps-round2.md:196-208`, `scripts/test-capacity-retry.ts:97-104`,
`scripts/test-enterprise-and-capacity.ts:164-190`.

## Cosmetic

### C1. A replayed `tmux_run` becomes `manage_task {Action: "list"}`

`src/stream/agy-tool-facade.ts:314-320` reads `args.action` and only converts when it is
`"run"`, but `tmux_run` takes `{name, command}` — the same file emits exactly that shape at
`src/stream/agy-tool-facade.ts:228-229`. Every replayed start therefore falls through to
`{Action: "list"}`.

Evidence: `toAgyCall("tmux_run", {name: "j", command: "sleep 1"})` returns
`{name: "manage_task", args: {Action: "list"}}`. Replay only: `toAgyCall` is called from
one place, `src/stream/stream.ts:500`.

Smallest fix: detect `command` instead of `action === "run"` in `TO_AGY_ARGS.manage_task`.

### C2. Management actions on `subagent` replay as an empty spawn

`src/stream/agy-tool-facade.ts:139-142` only special-cases `action === "stop"`, so a Pi
`subagent({action: "list"})` — or `status`, `interrupt`, `resume`, `steer` — replays as
`invoke_subagent` and `TO_AGY_ARGS.invoke_subagent`
(`src/stream/agy-tool-facade.ts:325`) fills the three required fields with empty strings.

Evidence: `toAgyCall("subagent", {action: "list"})` returns
`{name: "invoke_subagent", args: {TypeName: "", Role: "", Prompt: ""}}`. The same call is
schema-valid on the Pi side: `pi-subagents` lists `list`, `status`, `interrupt`, `resume`,
`steer` in `SUBAGENT_ACTIONS`.

Smallest fix: route every `action` to `manage_subagents` and let `TO_AGY_ARGS` map the
action name, rather than only `stop`.

### C3. `<ADDITIONAL_METADATA>` also lands on Pi's synthetic summarization turns

`src/stream/stream.ts:343` appends the block to the last text part of every
`role: "user"` message. Pi builds its compaction and branch-summary requests as a lone
`role: "user"` message (`node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js:505`,
`.../branch-summarization.js:223`), so a summarization prompt now carries
`The current local time is: …` after Pi's own instruction.

The `<USER_REQUEST>` wrapper already did this before the change, so this is a small
extension of an existing inaccuracy rather than a new class of bug. No parser depends on
the old shape: `scripts/compare-agy-body.ts` compares part key signatures, not text, and
`scripts/test-model-routing.ts:47-52` strips the block before asserting.

Smallest fix: none required. Pass a flag from the summarization path if it ever matters.

### C4. An image-only user turn gets neither the envelope nor the metadata

`src/stream/stream.ts:343-361` only edits parts that already carry non-empty text, so a turn
whose content is a single inline image is sent unwrapped and without a timestamp. The same
loop means the metadata is attached to the last non-empty text part of a multi-part turn,
which is what the CLI does; only the all-image case diverges.

Unproven: what agy sends for an image-only turn. No Oracle capture covers it.

### C5. The prompt advertises `call_mcp_tool` when no tools are declared at all

`src/stream/stream.ts:1255` computes the mask from the tool list, and
`servedAgyToolNames([])` returns `["call_mcp_tool"]`, but `convertTools` returns `undefined`
when the list is empty (`src/stream/stream.ts:1045`), so a `-nt` turn renders one tool line
with no `tools` field on the wire. Pre-existing in kind — the prompt used to advertise
eighteen names against the same empty wire — and smaller now.

### C6. `compare-agy-body.ts` still exits 1, unchanged from HEAD

`node scripts/run-ts.mjs scripts/compare-agy-body.ts` reports one structural difference on
the agent body, `request.systemInstruction.parts[0].text`. The same difference, and the same
exit code, appear in a clean checkout of `6a60df3` (`git worktree add --detach`, run, remove),
so the change did not introduce it. What did change: the accepted
`request.tools[0].functionDeclarations.length` difference (18 vs the capture's 15) is gone
and the report now prints `decl agent: 12 sent; 4 of the capture's 15 are the recorded gaps`.

### C7. `yarn check` fails inside a Pi subagent

`yarn check` fails at `scripts/test-model-routing.ts:2043` when the process inherits
`PI_SUBAGENT_CHILD=1`, because `isSubagentTurn()` (`src/stream/agy-tool-facade.ts:40`) adds
`subagent_type` to `labels` (`src/utils/util.ts:221`) and the assertion expects the
parent's nine keys. Pre-existing and environmental — the gate passes with the variable
unset — but anyone running the gate from a subagent sees a red suite that has nothing to do
with their change.

### C8. The reverse `invoke_subagent` mapping sends a path where agy sends a mode

`src/stream/agy-tool-facade.ts:330` writes `Workspace: args.cwd` while the forward
direction documents at `src/stream/agy-tool-facade.ts:246-249` that `Workspace` is a mode
(`inherit`/`share`/`branch`), not a path; `worktree: true` is dropped entirely. Replay
fidelity only.

Evidence: `toAgyCall("subagent", {agent: "explore", task: "t", worktree: true})` returns
`args: {TypeName: "explore", Role: "explore", Prompt: "t"}` with no `Workspace`.

## Verified good

- **The mask reaches the wire and follows the live tool list.** A stock surface (`read`,
  `bash`, `edit`, `write`, `google_search`) declared
  `read_file, run_command, write_file, edit_file, search_web, call_mcp_tool` in all 38
  captured bodies. Resuming the same session with `-t read` declared
  `read_file, call_mcp_tool`. `resolveCurrentTools` (`src/stream/stream.ts:272-285`) reads
  Pi's replay helper, which applies every `toolsAdded`/`toolsRemoved` delta in order
  (`node_modules/@earendil-works/pi-ai/dist/utils/transcript.js:41-52`), so the mask is per
  turn, per surface, and per subagent process.
- **Pi does not require history names to stay declared, and neither does the backend.** The
  `-t read` resume sent `contents` with a `run_command` functionCall and its
  functionResponse while declaring only `read_file` and `call_mcp_tool`; the response was
  `stopReason: stop`, text `SECOND`. Pi's own contract says the same:
  `node_modules/@earendil-works/pi-ai/dist/utils/transcript.d.ts:74` — with `"none"` "only
  the top-level tool list exists; it always holds the current tools".
- **The envelope is on user turns and off tool-result turns.** Captured turn 0:
  `<USER_REQUEST>\n…\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: …`.
  The `run_command` functionResponse turn carries no metadata and no wrapper. It is also
  placed on the right part of the inline-system fallback, where `inlineSystemInstruction`
  prepends the prompt as `parts[0]` (`src/stream/stream.ts:1215`) after the metadata has
  already been attached to the user request.
- **`localIsoTimestamp` emits a real offset.** `src/utils/util.ts:250-262` builds the stamp
  from `getTimezoneOffset`, and `scripts/test-user-envelope.ts` plus
  `scripts/test-inline-system.ts:220` assert the `[+-]HH:MM` form.
- **Claude takes a budget, and nothing else reads a level.** The captured
  `claude-sonnet-4-6` body carries
  `generationConfig: {maxOutputTokens: 64000, thinkingConfig: {includeThoughts: true, thinkingBudget: 1024}}`.
  `thinkingLevel` is written only at `src/models/models.ts:690` (the Gemini-4 branch) and
  read nowhere in `src/`; `thinkingLevelMap` is Pi's catalog concept, unrelated to the
  wire (`src/types/types.ts:105-118`).
- **The capacity ladder is bounded and pre-stream.** See R3 for the attempt clamp and the
  placement of the `continue`; `scripts/test-enterprise-and-capacity.ts:164-190` drives a
  500 → 200 recovery and asserts exactly two requests.
- **`search_web` keeps the domain.** `toPiCall("search_web", {query: "pi agents", domain:
"github.com"})` returns `{query: "pi agents site:github.com"}`, and the declaration at
  `src/stream/agy-tool-declarations.ts` does carry a `domain` property, so the model can
  send one.
- **Install is unaffected.** `corepack yarn install --immutable` passes with Yarn 4.18.0;
  `cross-spawn` resolves to 7.1.2 and is linked; the single lock entry follows the same
  `resolutions` convention already used for `undici` and `minimatch`;
  `npmPreapprovedPackages` is accepted without a warning.

## Unproven

- Whether the Antigravity backend rejects a functionResponse whose name differs from its
  functionCall (R2). It would need a `subagent` stop in history, which needs `pi-subagents`
  in the scratch agent dir and a child to stop.
- Whether `tmux_run` and `tmux_jobs` exist as named. Neither is registered anywhere under
  `~/.pi/agent/npm/node_modules`, so `manage_task` is never declared on this machine and R1
  and C1 cannot fire here. `todo`, `intercom`, `ask_user_question` and `subagent` were all
  confirmed as real tool names in the installed extensions.
- Whether `thinkingBudget: 0` (the `--thinking off` claude branch,
  `src/models/models.ts:681-683`) is accepted. The live call carrying it failed with the
  capacity refusal, not an `INVALID_ARGUMENT`, which is consistent with acceptance but does
  not prove it.
- What agy sends for an image-only user turn (C4).

## Reproduction

```bash
cd /home/ralexx/workspace/my-pi-extensions/pi-antigravity
corepack yarn check                    # clear PI_SUBAGENT_* first, see C7
corepack yarn verify:routing
node scripts/run-ts.mjs scripts/compare-agy-body.ts
# real Pi (scratch agent dir, nothing installed from disk):
SCRATCH=$(mktemp -d); mkdir -p "$SCRATCH/agent"
printf '{ "packages": ["%s"] }\n' "$PWD" > "$SCRATCH/agent/settings.json"
# copy only the `antigravity` entry from ~/.pi/agent/auth.json into "$SCRATCH/agent/auth.json"
BODY_OUT=/tmp/bodies mitmdump -q -s scripts/capture-body.py --listen-port 8097 &
PI_CODING_AGENT_DIR="$SCRATCH/agent" PI_AUTH_PATH="$SCRATCH/agent/auth.json" \
  HTTPS_PROXY=http://127.0.0.1:8097 NODE_EXTRA_CA_CERTS=~/.mitmproxy/mitmproxy-ca-cert.pem \
  pi -ns -np -nc --mode json -p --session-id audit --model antigravity/gemini-4-hydrogen \
     "Use the bash tool to run exactly: echo hi. Then reply with exactly: DONE"
# then, with `run_command` no longer declared:
PI_CODING_AGENT_DIR="$SCRATCH/agent" PI_AUTH_PATH="$SCRATCH/agent/auth.json" \
  HTTPS_PROXY=http://127.0.0.1:8097 NODE_EXTRA_CA_CERTS=~/.mitmproxy/mitmproxy-ca-cert.pem \
  pi -ns -np -nc -t read --mode json -p --session-id audit --model antigravity/gemini-4-hydrogen \
     "Reply with exactly: SECOND"
```

## Fixes applied after this audit

All three risky findings are closed; the eight cosmetic ones are unchanged and recorded
above.

- **R1** — `SERVED_BY` now demands every listed Pi tool (`servedAgyToolNames` uses `every`,
  `src/stream/agy-tool-facade.ts:126`), so `manage_task` is declared only when both
  `tmux_run` and `tmux_jobs` are on the request and its argument-based target always
  exists. `scripts/test-agy-tool-facade.ts` pins both single-tool cases as _not served_.
- **R2** — the replayed call and its response now agree: `convertMessagesWithMetadata`
  records the wire name per call id (`src/stream/stream.ts:430`) and the response reads it
  before falling back to the static map (`src/stream/stream.ts:574`). A `subagent` stop
  emits `manage_subagents` on both sides.
- **R3** — a 500 is retried only when it reads like load or carries no body, which keeps
  the Oracle `capErr500` single 4 s retry and drops the five wasted steps for a rejected
  request (`src/stream/stream.ts:1721`). `scripts/test-capacity-retry.ts` adds the
  deterministic-500 case as terminal.

Re-verified after the fixes: `yarn check` exit 0, `yarn verify:routing` 596 assertions,
`compare-agy-body` unchanged, and the three touched test scripts pass.
