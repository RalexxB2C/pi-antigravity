# Claude thinking: `thinkingLevel` is accepted and ignored

Live probe against the Antigravity backend, 2026-11-30, `claude-sonnet-4-6` on
`:streamGenerateContent`. Read-only: the script lives outside the repo and no code
under `src/` was touched.

## Question

`agy` always sends `{includeThoughts: true, thinkingBudget: 1024}` together with
`maxOutputTokens: 64000` for Claude (`claude-sonnet-4-6`, `claude-opus-4-6-thinking`),
and refuses `--effort` for Claude entirely — captured in `capH`, `capO`, `capP`.
Our provider sends `thinkingLevel` for `claude-*` because `THINKING_LEVEL_MODELS`
matches them. Both fields are accepted without an error, so the wire alone cannot
say which one the backend honours.

## Method

One request per row, same prompt, same account, header
`User-Agent: antigravity/cli/1.5.20 (aidev_client; os_type=linux; arch=amd64; cl=1031873201; auth_method=consumer)`.
A wrong client version returns `200` with the body `This version of Antigravity is no
longer…` and no model output, so the version string matters: an earlier run with
`antigravity/1.5.24` produced exactly that canned text and would have been misread as
"both configs work".

`thoughtChars` counts characters of parts carrying `thought: true`; `promptTokenCount`
comes from `usageMetadata`.

| prompt       | config                 | maxOutputTokens | status  | thought parts | thought chars | promptTokens |
| ------------ | ---------------------- | --------------- | ------- | ------------- | ------------- | ------------ |
| "reply ok"   | `thinkingLevel: HIGH`  | 64              | 200     | 0             | 0             | 14           |
| "reply ok"   | `thinkingBudget: 1024` | 64              | **400** | —             | —             | —            |
| "reply ok"   | `thinkingLevel: HIGH`  | 64000           | 200     | 0             | 0             | 14           |
| "reply ok"   | `thinkingBudget: 1024` | 64000           | 200     | 2             | 2             | 43           |
| bat-and-ball | `thinkingLevel: HIGH`  | 64000           | 200     | 0             | 0             | 45           |
| bat-and-ball | `thinkingBudget: 1024` | 64000           | 200     | 3             | 31            | 74           |
| bat-and-ball | `thinkingBudget: 8192` | 64000           | 200     | 47            | 515           | 74           |

## Findings

1. **`thinkingLevel: HIGH` yields no thinking at all** — zero thought parts on both a
   trivial and a reasoning prompt. The field is accepted (200, normal answer) and
   silently ignored, which is the worst shape of divergence: no error, no signal.
2. **`thinkingBudget` is honoured and scales** — 31 characters of thinking at 1024,
   515 at 8192, same prompt.
3. **The backend injects the extended-thinking preamble only for `thinkingBudget`** —
   `promptTokenCount` is 29 higher for every budget row than for the matching level row
   (43 vs 14, 74 vs 45), independent of the thinking it then produced.
4. **`thinkingBudget` requires `max_tokens` above the budget** — with
   `maxOutputTokens: 64` the backend answered
   `400 invalid_request_error: max_tokens must be greater than thinking.budget_tokens`.
   Any budget-based config must keep `maxOutputTokens` at `agy`'s `64000`.

## Consequence for this provider

Sending `thinkingLevel` to Claude does not merely differ from `agy` on the wire — it
turns extended thinking off. Two options, both needing a decision:

- **Match `agy`**: for `claude-*` send `{includeThoughts: true, thinkingBudget: 1024}`
  with `maxOutputTokens: 64000`, dropping `claude-` from `THINKING_LEVEL_MODELS`.
  Cost: Claude loses the per-effort ladder (`low`/`medium`/`high` all become 1024)
  because `agy` does not offer one.
- **Keep the ladder**: leave `thinkingLevel`, accept that Claude never thinks. Not
  recommended — the model silently loses a capability it is advertised as having.

## Reproduction

Scripts (throwaway, outside the repo): `/tmp/r3/probe-claude.mjs`,
`/tmp/r3/probe-claude-hard.mjs`, `/tmp/r3/probe-claude-8192.mjs`. Each reads the
first unexpired account from `~/.pi/agent/antigravity-accounts.json`, sends the two
configs, and prints one JSON line per request.
