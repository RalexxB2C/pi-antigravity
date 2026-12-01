# Glossary

Terms this repository uses in its own sense. Kept free of implementation detail on
purpose — the code is the source for how each one works.

**agy** — Google's Antigravity CLI agent. The reference client: when this extension and
agy disagree about what goes over the wire, agy is the baseline and the difference is
either a finding or a documented choice. A claim about parity is a claim about the wire,
not about what Pi shows on screen.

**Tool facade** — the translation layer that presents Pi's tools to the model under agy's
names and turns the model's calls back into Pi tools. Incoming: agy's names become Pi
calls. Outgoing: Pi calls become agy-shaped calls so a replayed history looks like a CLI
transcript. Its central property is that a name is on the wire only if something can
answer it — see
[ADR 1](adr/0001-dynamic-tool-declaration-mask.md).

**Shadowed tool** — a Pi tool with no declaration of its own on the wire, because the
facade has no agy name to give it. It is not unreachable; it just cannot be called by its
own name. Most tools in a normal installation are shadowed.

**Carrier call** — the single shape a shadowed tool travels in, and the reason a shadowed
tool still works. Unlike a declared call, which rewrites the model's arguments into agy's
spelling, a carrier call passes the arguments through as the Pi tool expects them.

**Provider continuation** — the backend's own `finishReason` for a turn it cut at its
output ceiling. It is a truncation, not a failure: what arrived is real output and Pi
keeps it. Distinct from a **bridge turn**, and never a reason to abandon the turn.

**Bridge turn** — text this extension synthesizes to stand in for a user turn the history
is missing, so that the wire shape agy expects stays valid. It is our invention: the model
answers it, the backend never sends it.

**Capacity ladder** — the bounded retry schedule used when the backend reports it has no
room (quota exhausted, transient backend fault). Distinct from an error the user must act
on: a capacity failure is retried on a schedule, a rejected request is not. The first
delay matches agy; the number of attempts is ours to choose.

**Oracle** — the captured agy traffic a claim is checked against. A finding without an
oracle capture is an opinion, and the capture is named (`capC[23]`) wherever it is cited.
