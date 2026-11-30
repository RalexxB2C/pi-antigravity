# Project rules

## Installing into Pi: GitHub source only

This extension is installed into and updated in Pi **only from the GitHub source**. Never
install it from the local checkout, a local path, a `file:` spec, or a packed tarball, and
never copy files into `~/.pi/agent/npm/node_modules/pi-antigravity` by hand.

Use:

```bash
pi install git:github.com/RalexxB2C/pi-antigravity@main
pi update git:github.com/RalexxB2C/pi-antigravity@main
# or, to update every installed extension from its own recorded source
pi update --extensions
```

Do not use:

```bash
pi install .                  # or any absolute/relative local path, file:, *.tgz
pi update .                   # local sources cannot be updated anyway
cp -r src dist ~/.pi/agent/npm/node_modules/pi-antigravity/
```

Why: the installed copy must be traceable to a commit. A local install replaces the git
source in `settings.json`, so `pi list` can no longer say which commit is running, and a
hand-patched `node_modules` copy silently masks a change that was never pushed.

## Delegation: OpenCode through `hc`, never the `subagent` tool

Do not call Pi's `subagent` tool in this repository. Delegation goes to OpenCode through
`hc` (or intercom). Pi subagents inherit this session's model and burn the same Antigravity
accounts, so they must not be used here.

Launch a delegate with `hc run --bg --name <name> --cwd <repo> opencode "<task>"` and have
it report back with `hc send $HC_TERMINAL_ID "<result, files, verification>"`.

## Verifying local changes

Run the checkout's own checks from the checkout (`yarn typecheck`, `yarn typecheck:scripts`,
`yarn test`, `yarn check`, `node scripts/...`, a real `pi -p` turn against the checkout where
applicable). `yarn typecheck` covers `src/`; `yarn typecheck:scripts` covers the tooling in
`scripts/` that `tsconfig.json` excludes, and both run under `yarn check`. `scripts/test-*.ts`
stay out of it on purpose: they are executed by `yarn test` and several fixtures pass
structural subsets of pi's types that strict checking rejects by design. Do not
prove a change by reinstalling it from disk. If a commit is needed for an integration
check, push it first, then install or update from the GitHub source.
