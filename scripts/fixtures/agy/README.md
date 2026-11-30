# Captured agy request bodies

Each file is one real request body from the official `agy` CLI, stored after
`--save` reduced the volatile parts: ids become `<uuid>`, the project id becomes
`<project>`, and the system instruction collapses to its section list
(`<sections:…>`) or, when a prompt carries no tags, to its length.

Provenance of the current files: `agy` 1.5.20, model `gemini-4-hydrogen-medium`,
captured 2026-11-30 through mitmproxy. The run asked the CLI to spawn one child
agent, so the same capture holds both turn kinds.

Measurements from that capture (`request.contents`, `systemInstruction`, `tools`,
`labels` of each posted body):

| turn | instruction | sections | declarations | labels that matter |
| --- | --- | --- | --- | --- |
| parent (`agent-body.json`) | 39 950 chars | 13, `guidelines` fourth | 15, `read_file` … `ask_question` | `cascade_id`, `root_cascade_id`, `trajectory_id` |
| child (`subagent-body.json`) | 40 695 chars | 14, the parent's 13 plus `subagent_reminder` last | the same 15, in the same order | the parent's, plus `parent_cascade_id` and `subagent_type` |
| `web_search` (`search-body.json`) | 282 chars | none | none | none |

The child therefore differs from the parent in exactly two ways: the appended
`<subagent_reminder>` section, and the two extra labels. Its declaration set is
identical, so nothing in this client narrows the tool surface on a child turn.

An earlier commit message claimed a child turn declares five tools. That is
wrong, and the files here are the measurement that refutes it. Re-check with:

```bash
node scripts/run-ts.mjs scripts/compare-agy-body.ts --save agy.har   # refresh from a capture
node scripts/run-ts.mjs scripts/compare-agy-body.ts                  # ours vs these files
```

`--save` needs one capture that contains the turn kinds it should write; kinds
absent from the capture are left untouched, and `web_search` needs no tool
declarations to be recognised.
