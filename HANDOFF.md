# mcp-app-ui phase B handoff

Logical project `bolt-mcp-app-ui`. Package `mcp-approval-desk`. This inner repository is the product source. The private wrapper is `C:\Users\Roy Harden\OneDrive\PJ-OD\Bolt.New\mcp-app-ui`. Chat exports belong there, not in this repository.

Service work `mcp-app-ui-phase-b-001` depends on accepted activation `mcp-app-ui-activation-001` at `1223090035b642286f70114e348815f50f04be66`. That acceptance is the local activation slice only. Builder `paired-grok-20261106-gdl51-10`. Reviewer `paired-grok-20261106-grv11-10`. Integrator acceptance of this phase B commit is separate.

The carried behavior check is `npm test`. That script runs `build:view` and then `vitest run --config vitest.config.ts`, because a clean tree does not contain gitignored `server/generated/view-html.ts`. `npm run lint` remains `tsc --noEmit` and is not a separate style linter.

Not in this slice: push, audit remediation, eval, held-out, live or paid model calls, Deno deploy, Supabase, browser gold, a dev server, and `bolt-cut-the-crap-feed-reader`. Nine npm audit findings and the lab chunk-size warning stay recorded leftovers. No hook is installed in this public tree. Exact-session autosave is the `AGENTS.md` boot policy, with `--format both` and the wrapper destination above.
