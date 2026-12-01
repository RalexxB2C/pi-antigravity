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

**Capacity ladder** — the bounded retry schedule used when the backend reports it has no
room (quota exhausted, transient backend fault). Distinct from an error the user must act
on: a capacity failure is retried on a schedule, a rejected request is not. The first
delay matches agy; the number of attempts is ours to choose.

**Oracle** — the captured agy traffic a claim is checked against. A finding without an
oracle capture is an opinion, and the capture is named (`capC[23]`) wherever it is cited.
