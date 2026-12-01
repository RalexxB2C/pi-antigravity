# Round 2: what the first pass missed — ai-antigravity vs agy 1.5.20

Measured 2026-11-30 21:37–21:42 UTC against `agy` 1.5.20 on a logged-in account.
Twenty headless CLI runs were captured through mitmproxy into `/tmp/agy-r2/cap*/cap.har`
(25 MB): agent turns, `web_search`, a typed subagent, an image generation, and forced
429/500/404. The extension's own bodies were rebuilt in process and diffed against those
captures with `scripts/compare-agy-body.ts`; the rest was read out of `src/`.

This document does not reopen anything listed as closed in
[`agy-parity-gaps-1.5.20.md`](./agy-parity-gaps-1.5.20.md). Every claim names a HAR entry,
a file:line, or a command result.

## Baseline: the wire shape still matches

```text
$ node scripts/run-ts.mjs scripts/compare-agy-body.ts
  decl   partial install (read only): read_file, call_mcp_tool
  decl   agent: 12 sent; 4 of the capture's 15 are the recorded gaps
                  (schedule, define_subagent, run_workflow, swarm)
agent: matches
search: matches
  decl   subagent: 12 sent; 4 of the capture's 15 are the recorded gaps
  subagent: matches

$ node scripts/run-ts.mjs scripts/compare-agy-body.ts --ours /tmp/agy-r2/capC/cap.har
agent: matches
search: matches
```

The capture declares fifteen names and we declare twelve: the six nothing in Pi can carry
are recorded as gaps, and the names only an MCP-equipped CLI declares (`call_mcp_tool`,
`list_resources`, `read_resource`) are the difference between that fifteen and the twelve
this document counts as served. A host with only `read` installed declares just
`read_file` and `call_mcp_tool`, which the script now builds and checks end to end.

Envelope key order in the capture is exactly ours: `project, requestId, request, model,
userAgent, requestType`, inner `contents, systemInstruction, tools, labels,
generationConfig, sessionId` (`capA[19]`). The search turn is byte-identical, including
the `You are a search engine bot…` system instruction and
`googleSearch.enhancedContent.imageSearch.maxResultCount: 5` (`capC[23]`).

So the remaining differences are not in the shape. They are in what we put inside it.

## 1. Claude gets the wrong thinking field (unexplained divergence)

agy, for both Claude models, at every effort:

```text
capH[20] claude-sonnet-4-6          {"maxOutputTokens":64000,"thinkingConfig":{"includeThoughts":true,"thinkingBudget":1024}}
capP[20] claude-sonnet-4-6          same
capO[19] claude-opus-4-6-thinking   same
capI[19] gpt-oss-120b-medium        {"maxOutputTokens":32768,"thinkingConfig":{"includeThoughts":true,"thinkingBudget":8192}}
```

agy has no effort dial for Claude at all — it refuses the flag:
`--effort is not supported for model claude-sonnet-4-6`.

Ours (`src/models/models.ts`), `THINKING_LEVEL_MODELS = /^(claude-|gemini-4|gemini-3\.8-flash)/`
sends `thinkingLevel` for every `claude-*` id, so a Claude turn carries
`{"includeThoughts":true,"thinkingLevel":"HIGH"}` and never a budget.

`compare-agy-body.ts` cannot see this: it builds one body, for `gemini-4-hydrogen`.
The `thinkingLevel` line in the round-1 report (`thinkingConfig {includeThoughts: true,
thinkingLevel}`) was generalized from hydrogen, and the hydrogen captures do confirm it
(`capA[19]` MEDIUM, `capJ[20]` HIGH, `capN[19]` `100` for xhigh — all matching
`THINKING_LEVEL_BY_EFFORT`).

The probe that settled it (`docs/agy-claude-thinking-probe.md`): the endpoint answers 200
to `thinkingLevel: "HIGH"` on `claude-sonnet-4-6` but returns zero thought parts, while
`thinkingBudget: 1024` returns thoughts (31 → 515 characters). The level is therefore a
fingerprint that costs the model its thinking, and the trade was made for the budget:
`src/models/models.ts` now sends `thinkingBudget: 1024` for every `claude-*` id, which is
also exactly what agy sends at every effort. Gemini 4 and `gemini-3.8-flash` keep their
level, where the capture shows the level is honoured.

## 2. User turns: the metadata envelope is there, the settings notice is not

`capC[22]`, one user part, three envelopes:

```text
<USER_REQUEST>
Fetch the page https://example.com and quote its main heading. Use whatever web tool you have.
</USER_REQUEST>
<ADDITIONAL_METADATA>
The current local time is: 2026-11-30T22:37:34+01:00.
</ADDITIONAL_METADATA>
<USER_SETTINGS_CHANGE>
The user changed setting `Model Selection` from None to Gemini 4 Hydrogen (Medium). No need to comment on this change if the user doesn't ask about it. If reporting what model you are, please use a human readable name instead of the exact string.
</USER_SETTINGS_CHANGE>
```

We now send `<USER_REQUEST>` and `<ADDITIONAL_METADATA>` on a genuine user turn
(`src/stream/stream.ts:435` and `:347-349`, offset from
`src/utils/util.ts` `localIsoTimestamp`), so local time reaches the model the way agy
delivers it. A `functionResponse` turn carries neither envelope — that turn is the tool
result, not a user request, and decorating it would move the text.

`<USER_SETTINGS_CHANGE>` remains absent, deliberately: agy uses it to tell the model which
model the user selected, so its answers can name one. Pi's model is part of its own system
prompt, so the notice would duplicate a fact the model already has. If a Pi prompt ever
stops naming the model, this envelope is where that statement belongs.

## 3. `SYSTEM_MESSAGE`: agy's injection channel, absent here

`capK[19]` shows two consecutive `role: "user"` turns — the prompt, then a notice:

```text
The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the
system as important information to pay attention to.

<SYSTEM_MESSAGE>
[Message] timestamp=2026-11-30T21:40:07Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.
</SYSTEM_MESSAGE>
```

The same envelope carries a subagent's task from its parent (`capD[25]`, with
`priority=MESSAGE_PRIORITY_HIGH`, `sender=<parent cascade uuid>`).

We have no equivalent. Pi injects its own notices as a plain extra user message, so a
model that has seen agy transcripts sees a different convention.

## 4. Twelve names are declared, and every one is served

`src/stream/agy-tool-facade.ts` declares agy's fixed namespace and maps it back to Pi,
in both directions. Twelve names are declared, and each one resolves to a Pi tool that
exists:

| Declared (agy)     | Served here as                          |
| ------------------ | --------------------------------------- |
| `read_file`        | `read` ✓                                |
| `write_file`       | `write` ✓                               |
| `edit_file`        | `edit`, single replacement only ✓       |
| `run_command`      | `bash` ✓                                |
| `search_web`       | `google_search` ✓                       |
| `ask_question`     | `ask_user_question` ✓                   |
| `call_mcp_tool`    | any Pi tool, by name ✓                  |
| `update_steps`     | `todo` ✓                                |
| `manage_task`      | `tmux_run` / `tmux_jobs`, by `Action` ✓ |
| `send_message`     | `intercom` ✓                            |
| `invoke_subagent`  | `subagent` ✓                            |
| `manage_subagents` | `subagent`, by `Action` ✓               |

Five of these are renames rather than translations: agy grew a step tracker, a task
manager, agent messaging and two subagent names where Pi ships `todo`, `tmux_run`/
`tmux_jobs`, `intercom` and `subagent`. `subagent` is one Pi tool and two agy names, so
the direction is chosen by the call itself (`Action: "stop"` is a control call, anything
else spawns) — not by a last-write-wins lookup, which is what a naive reverse map gives.
`invoke_subagent`'s `Model` is passed through untranslated: agy's tiers (`flash_lite`,
`flash`, `pro`) are not Pi model ids, and a silent substitution would be worse than the
subagent tool's own answer about its valid choices.

Six names are no longer declared, because nothing in Pi can carry them: `schedule`,
`define_subagent`, `run_workflow`, `swarm`, `list_resources`, `read_resource`. Declaring
them advertised a dead end, which is the failure this table used to describe. If agy
documents one of them, the CI ramp catches it: `scripts/compare-agy-body.ts` compares the
declared set per fixture and fails on a name in the capture that we neither declare nor
explain.

Declarations are dynamic: a name is declared only when the Pi tool it serves is on the
request (`servedAgyToolNames`), so an installation without `pi-subagents` and `intercom`
declares only what it has, and `call_mcp_tool` is always there. See
`docs/adr/0001-dynamic-tool-declaration-mask.md`.

One argument loss remains inside the served twelve: `run_command` declares `IsDaemon`,
`NotificationTimeoutSeconds`, `WaitMsBeforeAsync`, `toolSummary`; only the command line
and a timeout survive. `search_web`'s `domain` is no longer dropped — it becomes a
`site:` operator on the query, the way agy builds it (`capC[23]` sends
`"https://example.com main heading site:example.com"`).

## 5. Image generation is a subagent in agy, a single call here

`capD` two runs in one session:

```text
capD[25] model=gemini-4-hydrogen-tiered-high subagent_type=image-generator si=6517
         sections: user_information, messaging, artifacts, subagent_reminder
         tools:    generate_image, read_file, send_message, manage_task
capD[27] POST /v1internal:generateContent   requestType=image_gen
         project=aicode-consumers  model=gemini-3.1-flash-image
         requestId=image_gen/1796074679048/ba7af05d-…/2
         request: {contents:[{role:user,parts:[{text:"A single vibrant red 3D cube …"}]}],
                   generationConfig:{candidateCount:1, imageConfig:{aspectRatio:"1:1"}}}
         no labels, no sessionId, no tools, no systemInstruction
```

The parent agent declares no `generate_image`; it spawns the typed subagent, which
rewrites the user's request into art direction and then calls the image endpoint. The
generated prompt is the subagent's work, not the user's words.

Our `src/image/image.ts` builds the same body (same endpoint, `requestType`, project
fallback, `candidateCount: 1`) with two differences: `requestId` ends in `/1` where the
capture shows `/2` (the step index of the session, which we do not track for images), and
the prompt is passed through as typed — no rewriting subagent, no `subagent_type:
image-generator` sibling.

## 6. Retry policy, measured

```text
capErr429: 429 at 21:41:23.233 → retry at 21:41:27.240 (gap 4.0 s, body rebuilt, new requestId) → 200
capErr500: 500 at 21:41:34.786 → retry at 21:41:38.790 (gap 4.0 s, body rebuilt, new requestId) → 200
capErr404: 404 — no retry, straight to failure
error body: {"error":{"code":429,"message":"Resource has been exhausted (e.g. check quota).","status":"RESOURCE_EXHAUSTED"}}
```

agy retries both 429 and 500 exactly once, after 4 seconds, with a fresh `requestId`, and
treats 404 as terminal. We run a bounded capacity ladder
(`src/stream/stream.ts` `CAPACITY_BACKOFF_DEFAULT_MS`, `capacityBackoffMs`): the first step
is now 4.0 s to match agy, 500 is retried like 429 and 503, and the ladder deliberately
tries more than once where the CLI gives up — the attempt count differs, the first delay
does not.

## 7. Small drift worth one line each

- Parent system prompt is 39,948 chars / 14 sections today (`capA[19]`); round 1 recorded
  42,696 / 13. The prompt shrank and gained a section: it is not a stable reference.
- Claude, gpt-oss and `gemini-3.8-flash` get 11 sections (36,653 chars), hydrogen gets
  14 (39,948). Section set is chosen per model family, which our Pi-owned prompt does not
  model at all.
- `[functionCall, thoughtSignature]` and a bare `[functionCall]` coexist in one turn
  (`capC[27]`), and `capK` replays a `role: "model"` turn whose only content is a
  `thoughtSignature` plus 10 characters of text — the replay shape for thinking blocks is
  freer than "signature always accompanies the call".
- agy publishes its model catalog to the client as a static `CATALOG` blob; our catalog is
  owned by Pi. Not a defect, but it means a model that appears in agy can be missing here
  until our table catches up.

## What to do with this

1. §1 is closed in favour of the model: Claude turns carry `thinkingBudget: 1024`, so
   thinking works and the field matches agy instead of only the level label. The probe is
   in `docs/agy-claude-thinking-probe.md`; `scripts/test-model-routing.ts` and
   `scripts/verify-routing-invariants.ts` pin the new config.
2. §4 is closed: twelve names are declared and every one is served, the six nothing can
   carry are gone, and the mask shrinks to what the installation actually has. The
   decision and its costs are in `docs/adr/0001-dynamic-tool-declaration-mask.md`.
3. §2 (`ADDITIONAL_METADATA` local time) is closed: a genuine user turn carries
   `<USER_REQUEST>` and `<ADDITIONAL_METADATA>` with local time and offset.
4. §3 and §5 are design decisions, not fixes: they change where a feature lives.

## Verify these claims again

```bash
node scripts/run-ts.mjs scripts/compare-agy-body.ts --ours /tmp/agy-r2/capC/cap.har
node scripts/run-ts.mjs scripts/compare-agy-body.ts --ours /tmp/agy-r2/capD/cap.har
python3 -c "import json;h=json.load(open('/tmp/agy-r2/capH/cap.har'));print(json.loads(h['log']['entries'][20]['request']['postData']['text'])['request']['generationConfig'])"
grep -rn "THINKING_LEVEL_MODELS" src/models/models.ts
grep -rn "ADDITIONAL_METADATA\|USER_SETTINGS_CHANGE\|SYSTEM_MESSAGE" src
grep -n "PI_BY_AGY" -A10 src/stream/agy-tool-facade.ts
```

Captures live in `/tmp/agy-r2` (not in the repo): `capA`–`capQ` agent/search/subagent
runs, `capErr404/429/500` fault injection, `capProbe*` sanitizer probes, plus the worker's
own `capture.sh`, `diff.ts`, `ours.ts`, `replay.mjs`, `inject.py`.
