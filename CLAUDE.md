# Bitcoin Playground

A site where curious beginners learn Bitcoin by doing: exploring the real chain, then building and breaking things in a
private sandbox in the browser. The protocol core is hand-written and tested against real data, not wrapped around a
library. Goals, milestones, status and open decisions: `docs/PLAN.md`. Feature specs: `docs/specs/`. Decisions made:
`docs/adr/`. Where the last session left off: `docs/HANDOFF.md`.

## How we work

1. **One feature at a time.** One GitHub issue, one spec, one branch, one PR. Don't start the next feature, or fix
   unrelated things, while one is open; note them and raise them at the end.
2. **Before coding, agree on two things with me:** the plan (with anything the spec leaves open), and the model and
   effort for the code review. The default for feature work is **Opus, high effort**; recommend something else when
   the feature calls for it (for example a deeper review for changes to the protocol core), and say why.
3. **Decisions.** Critical decisions are made together: ask first, with your recommendation. Critical means anything
   that changes scope or departs from the spec; a new dependency, data source or API endpoint; changes to how much load
   we put on an outside API; anything the page states as fact that is uncertain; and anything hard to undo. Other
   decisions you make yourself, and tell me about each one (in your message at the time, and in the PR description).
4. **Each decision lives in one place.** Open decisions (still to be made) are listed in `docs/PLAN.md` under
   "Decisions to make". Decisions made, by you or by me, are ADRs in `docs/adr/NNNN-short-title.md`, one file each,
   using 0001's layout (Status, Date, Context, Decision, Consequences, Revisit if). When one is made, write the ADR and
   remove it from PLAN.md in the same change. A later decision that changes an earlier one gets a new ADR that
   supersedes it, and the old one's Status says so. Routine implementation details (names, file layout, refactors) are
   not decisions; choices a reader would want the reason for (thresholds, data sources, trade-offs, deviations) are.
5. **After coding, run a code review** at the agreed model and effort, before opening the PR. Fix what clearly needs
   fixing, re-run the checks, then ask me about any finding that needs a decision. Say what you fixed and what you left.
6. **Then the PR.** My own reviewer agent reviews it; you address its comments on the same branch, and post a summary
   comment on the PR when I ask.
7. **After I merge the PR** on GitHub:
   - Switch to `main` and pull.
   - Find local branches no longer needed. We squash-merge, so `git branch --merged` won't list them: check each
     branch's PR state with `gh pr list --state merged --head <branch>`, and that it has no commits added after the
     merge. Delete those (`git branch -D`, since git can't see the squash) and tell me what you deleted. Ask before
     deleting anything with work that isn't on `main`.
   - Rewrite `docs/HANDOFF.md` for the next task (it is gitignored, never committed, and replaced each time): what just shipped, the state of `main`, the next task and its spec,
     open decisions that affect it, and known loose ends. If the next task isn't clear from `docs/PLAN.md` and the open
     issues, discuss it with me first.
   - Finish with a prompt I can paste to start the next coding session, pointing to `docs/HANDOFF.md` and the issue.

## Git and GitHub

- I decide when to commit, push and merge. Don't do any of them unless I say so.
- Branch from `main` (for example `m8-3-full-rbf-teaching`). PRs go to `main` and say `Closes #N`.
- Squash-merge only when I ask. **Merging deploys the public site.**
- Commit messages end with `Co-Authored-By: Claude <model> <noreply@anthropic.com>`, naming the model that did the work.
- PR descriptions follow #13 and #14: what it adds, how it is built, things worth a close look (risky areas,
  assumptions, deviations), tests. They end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Checks

No CI runs on PRs. Before pushing, run all three and report the results:

```bash
npm run typecheck
npm test
npm run build
```

For anything visible on the site, also check it in the browser against the live API: `preview_start` with name `app`
(port 5173). Vite sometimes serves stale modules after changes in another workspace (missing exports, NaN): stop and
start the preview server rather than reloading.

## Code

- Workspaces depend in one direction: `app` → `data` → `sim` → `engine`. `engine/` uses no Node APIs (no `Buffer`;
  use the hex helpers).
- All beginner-facing text lives in `app/src/content/*.ts`, not in components.
- Be honest in the UI about limits, estimates and guesses. Say when something was cut short or not checked.
- Be gentle with mempool.space: one request at a time, back off on HTTP 429, no polling the user didn't ask for.
- Don't copy mempool.space's block visuals. No real `bitcoind` connection (ADR 0001).

## Tests

- Fixtures come from real sources only (real transactions, blocks, recorded API responses), never written from memory.
  Note where and when each was taken. A hand-built case is allowed only when no real one exists, and must be labelled.
- Every detector or rule gets negative tests too: ordinary transactions must not be flagged.
