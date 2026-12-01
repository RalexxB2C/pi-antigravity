# 1. Declare a dynamic mask of agy's tool names

- **Status:** accepted
- **Date:** 2026-11-30
- **Supersedes:** the fixed 18-name declaration in `src/stream/agy-tool-facade.ts`

## Why this is an ADR

It meets all three criteria: the wire shape is hard to reverse once clients and prompts
depend on it, it is surprising without this context (why does the declared set change
between two machines running the same extension?), and it trades a smaller, honest
advertisement against a stable one.

## Context

agy's backend expects its own tool namespace on the wire, so this provider renames Pi's
tool declarations on the way out and translates calls back on the way in. The original
implementation declared agy's full namespace — eighteen names — and translated only six
of them. The other twelve reached `toPiCall`, resolved to nothing, and the model got a
tool error for a tool it had been told exists.

Two constraints bound the fix. Pi tools are not always installed: `pi-subagents` and
`intercom` may be absent, and `tmux_run`/`tmux_jobs` come from another extension. And the
agy namespace itself changes: names appear (`update_steps`, `manage_task`,
`send_message`, `invoke_subagent`, `manage_subagents`) and names we never captured may go
live at any time.

## Decision

Declare twelve names, all of which have a Pi handler:

`read_file`, `write_file`, `edit_file`, `run_command`, `search_web`, `ask_question`,
`call_mcp_tool`, `update_steps`, `manage_task`, `send_message`, `manage_subagents`,
`invoke_subagent`.

Drop the six nothing in Pi can carry (`schedule`, `define_subagent`, `run_workflow`,
`swarm`, `list_resources`, `read_resource`) — declaring them advertises a dead end.

Declare them dynamically: a name reaches the wire only when the Pi tool that serves it is
present on the request, and `call_mcp_tool` — the carrier that reaches any Pi tool by
name — is always declared. A full installation declares twelve; a bare one declares two.

## Consequences

- A model that calls any declared name gets an action. The user-visible tool errors from
  the eighteen-name version are gone.
- The declared set differs between installations, and a captured transcript is therefore
  not comparable across them without knowing what was installed. The comparison script
  compares an expected set per fixture rather than a constant.
- `subagent` is one Pi tool and two agy names; its direction is decided by the call
  (`Action: "stop"` is control, anything else spawns), so a Pi `subagent` stop cannot be
  written to the wire as a spawn.
- A Pi tool with no agy counterpart (the wiki, the browser, a Tmux job) is reachable only
  through the generic `call_mcp_tool` shape, which describes its arguments as an opaque
  object. The model can call it, but only if it knows the name: the prompt names every
  shadowed tool of the request and gives the carrier call its shape, so a tool an extension
  advertises by name in its own instructions is not a dead end. It still gets no typed
  signature.
- A name agy documents later is neither declared nor translated. The failure is loud — a
  call to a name we never declared — and is caught by the comparison ramp, not silently
  mapped to something else.
- `ANTIGRAVITY_TOOL_FACADE=0` restores forwarding Pi's own declarations unchanged, for
  diagnosing whether a turn's shape or the facade is at fault.

## Alternatives rejected

- **Keep declaring eighteen and serve more.** Two of the six have no Pi meaning at all
  (`schedule`, `define_subagent` are subagent features Pi does not model), and
  `run_workflow`/`swarm` would duplicate the `subagent` tool that already exists.
  Declaring a name with a guess behind it is what produced the original errors.
- **Declare the fixed twelve regardless of installation.** Two of them (`send_message`,
  `invoke_subagent`/`manage_subagents`) would then point at tools that a given user does
  not have, which is the same dead end at a smaller scale.
- **Drop the facade and send Pi's names.** The backend expects agy's namespace; a model
  prompted by agy's own text would see names it does not recognise, and every captured
  request would diverge from the CLI's in a way no fixture could compare.
