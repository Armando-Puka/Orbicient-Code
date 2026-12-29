# Sync with T3

Orbicient Code is T3 Code's latest commit plus the Orbicient layer: the folder `orbicient/` holds the paths to remove, the branding rules, Orbicient's own files and a numbered patch series. A sync rebuilds Orbicient from T3's newest commit and that layer, checks the result, and ships it as a new commit. Nobody merges T3 by hand.

## How a sync works

```sh
vp run orbicient:sync           # quick run
vp run orbicient:sync -- --full # quick run plus the full test suite
```

1. Fetch Orbicient's shipping branch (`origin/main`) and T3's (`upstream/main`).
2. Take the layer from the latest Orbicient commit and build a candidate on T3's tip: removals, branding, formatting the files branding changed, own files, patches, the lockfile step and the translation catalogs. A `removePaths` entry that matches nothing in T3's tree holds the sync. The lockfile step only rewrites `pnpm-lock.yaml` (`--lockfile-only`); it installs no package and runs no package's install scripts.
3. Commit the candidate with two parents, the previous Orbicient commit first and the T3 commit second. The message carries the `Orbicient-T3-Base` trailer. The commit is on no branch yet.
4. Check it in a clean checkout of that commit. The forbidden-patterns guard runs first, before anything is installed, using the sync checkout's own installed dependencies (packages compared with the previous Orbicient commit). Any hold it raises ends the checks there, so a library the owner has not approved is never installed. Otherwise the checkout installs its dependencies and runs typecheck, the tests beside Orbicient's own and patched files, lint, `i18n:check` and `icons:check`.
5. In a full run, when the quick checks pass, run the whole suite under a scratch `HOME` and compare its failures with the baseline: T3's own failures at that T3 commit plus `orbicient/test-baseline.json`. T3's failures come from T3's tree with only the layer's removals and lockfile step applied (no branding, own files or patches), so nothing the layer strips is installed or run; a T3 test that fails only because it imports a removed path is counted as T3's. They are cached per T3 commit and removal list.
6. When a patch no longer applies, or checks fail and nothing holds, the repair agent gets one try. It is Claude Code (Opus 5.5, medium effort) with file tools only, no shell, in a throwaway checkout with no dependencies linked in. Its edits go back into the layer, and the sync rebuilds and re-checks the candidate from that layer. A repair that changes anything outside the `repairable` list in `orbicient/layer.json`, or that still fails, is held on a local branch. A hold, a privacy guard hit included, never goes to the agent.
7. When everything passes, push the commit to `origin/main` without force. A branch that moved in the meantime makes the push fail; nothing is rewritten.

Only one sync runs at a time per checkout. A second one finds the lock and records a `skipped` run. A lock older than one sync interval (8 hours) is taken over, so a crash or reboot cannot block later syncs.

A sync installs dependencies only in its own throwaway checkouts. It never installs the app and never quits, signals or restarts the running app.

## Results

| Status    | Meaning                                                                 |
| --------- | ----------------------------------------------------------------------- |
| `shipped` | Every check passed and the commit is on `origin/main`.                  |
| `held`    | Something needs the owner. Nothing shipped; the last good commit stays. |
| `failed`  | A check or step failed (or timed out). Nothing shipped.                 |
| `skipped` | Another sync was running in the same checkout.                          |

A shipped commit is labelled `quick-checked`, or `fully tested` after a full run.

## Holds and what to do with each

A hold always waits for the owner, even when a repair looks easy.

- **`new-address`**: the candidate reaches an outside address that is not in `orbicient/allowed-addresses.json`. Read what T3's change does with it. If its purpose is acceptable, add the host under the right purpose and commit. If not, remove or block the code in the layer: a path in `removePaths` or a privacy patch.
- **`new-library`**: T3 added a package that is denied or not approved in `orbicient/dependency-policy.json`. Approve it with a purpose and date in `approved`, or remove its use through the layer.
- **`privacy-guard`**: the guard found a privacy hit in the candidate: telemetry, T3's hosted sign-in or relay, a fetch from T3, another app's folders or secrets, a private endpoint, T3's machine identity or a native-library loader. The report lists each hit line. The agent never sees these. Remove or block the code through the layer (a path in `removePaths` or a privacy patch), or, if a hit is wrong, allow that line in the guard with a written reason. A guard that fails without printing its report (it crashed or could not start, for example after T3 changed a library the guard uses) holds here too, with its last output lines, since nothing was checked; fix the guard in the layer.
- **`removal-unmatched`**: a `removePaths` entry matched nothing in T3's tree, so T3 moved or deleted something the layer strips. Find where it went: point the entry at the new path, add the new path, or delete the entry if T3 dropped the feature.
- **`patch-unrepaired`**: a patch no longer applies to T3's tip and the agent's repair did not work. Build the candidate on the T3 commit from the report (see [Refresh and verify](#refresh-and-verify)), see which patch fails and why, and rewrite it against T3's new code.
- **`checks-unrepaired`**: checks failed and the agent's repair did not fix them, or it was not tried. Read the failing checks in the report and fix the cause in the layer.
- **`privacy-repair`**: the agent's repair changed something outside the `repairable` list in `orbicient/layer.json`: a patch or own file not on it, the series, `removePaths`, or a file a protected patch also writes. The repair is kept as a commit on a local branch named in the report, never pushed to the shipping branch. Review it, then merge it into the layer or drop it.
- **`tests-beyond-baseline`**: the full suite fails a test that neither T3 at that commit nor the machine baseline fails. Fix the cause in the layer. Add a test to `orbicient/test-baseline.json` only when it fails on this machine for a reason outside Orbicient, and say why in the commit.

When the `claude` command is not on the sync's `PATH`, a repair is not tried: the report says "agent unavailable" and the sync holds with `patch-unrepaired` or `checks-unrepaired`.

A `failed` run is a check that broke, a fetch or push that failed, or a step that ran past its time limit. The report shows the last lines of each failing check.

## Reports

Each run appends a section to the day's report, one file per day:

```
~/dev-journal/orbicient-code/active/t3-strip-out/sync-reports/<YYYY-MM-DD>.md
```

A section gives the result, the T3 commit and the previous sync's T3 commit, the Orbicient commit shipped or kept, the holds, what came in from T3, what the layer removed, each patch's result and each check's result with the output of the failures.

## Building and installing a Nightly

After a shipped scheduled run, the job builds a Nightly of the shipped commit with the label the sync gave it, unless that commit already has one with the same or a better label. So a commit is built once as `quick-checked` and again only when a full run raises it to `fully tested`; a label never goes down. A failed build leaves the sync shipped: the job adds a "Nightly build failed" section to the run's report and notifies.

Building by hand is the fallback, for a failed build or a manual sync. Use the commit in the report and the label the sync gave it:

```sh
vp run orbicient:nightly -- <commit> --label quick-checked   # or fully-tested
```

Builds go to `~/Library/Application Support/Orbicient Upgrades/`; the builder keeps the last three plus the installed version between installs. A manual `orbicient:sync` builds no Nightly. To get a `fully tested` build now, run the scheduled job's full run by hand; it syncs from the sync checkout and builds the Nightly when the run ships:

```sh
vp run orbicient:schedule -- run --full
```

Installing is always the owner's step, run from a terminal:

```sh
vp run orbicient:install-nightly
```

It installs only a `fully tested` build. To install a `quick-checked` build (or one with no recorded label), pass `--allow-quick-checked`. The confirmation asks you to type the version and the label.

It waits for Orbicient Code to quit, backs up the data folder and the app profile, swaps the app, relaunches it and verifies the data. Once verification succeeds, the installer keeps the new rollback backup (including the previous app) and removes older verified backups and older staged builds. It leaves running bundles, newer builds and failed or interrupted recovery folders alone. If the launch fails, it puts the backups back and reopens the previous app without cleaning up. It refuses to run from an agent's shell.

## The schedule

```sh
vp run orbicient:schedule -- install   # write the launchd job and load it
vp run orbicient:schedule -- run --full # a full run now, with its Nightly
vp run orbicient:schedule -- status    # installed, loaded, last exit, checkout, last full run
vp run orbicient:schedule -- remove    # unload the job and delete it
```

The job is `~/Library/LaunchAgents/com.orbicient.sync.plist`. It runs quick syncs at 04:00, 12:00 and 20:00 and the day's full run at 03:00. A run is the full run when no full run has started since the latest 03:00, so if the Mac sleeps through 03:00, the run on wake is the full one and the later slots stay quick. launchd runs slots missed during sleep once on wake, not once per missed slot, and never starts the job twice at the same time.

The job never runs from your checkout. It uses its own sync checkout, a git worktree of this repository:

```
~/Library/Application Support/Orbicient Sync/checkout
```

It shares this repository's refs and objects. Its fetch moves your `origin/main`, and a held repair's branch (`orbicient/held-repair-<date>-<commit>`) shows up in your branch list.

`install` creates it at `origin/main` if it is missing. Before each run, the job fetches `origin/main`, checks the latest commit out there (discarding any change in that checkout), and runs `vp i --frozen-lockfile` only when the lockfile changed or dependencies are missing. It then runs the sync from that checkout, so every run uses the scripts that last shipped. The sync's lock and T3 baseline cache live in that checkout too.

The job runs with a plain environment: home, a fixed path to Node 26 and Vite+, and the few system variables git needs. Nothing named `ORBICIENT_*` or `T3CODE_*` reaches it. `install` also puts the folder of the `claude` command it finds on your shell's `PATH` on the job's `PATH`, so the repair agent can run. If it finds none, `install` still succeeds and says agent repairs are off; install again from a shell where `claude` is found to turn them on. Its output goes to `sync.log` beside the reports.

When a run is `held` or `failed`, or its Nightly build fails, a macOS notification names the report, but only when that differs from the last run that had something to say: the same holds again, or another failure of the same kind, stay quiet, while each run still appends to the report. A shipped or skipped run stays quiet. If the job cannot update its checkout, or the sync ends without a report, the job writes the failure into the day's report itself and notifies.

A skipped run does not count as the day's full run; the next slot runs it.

`status` shows the job's last exit status from launchd, so a job that cannot start at all (for example after the Node version it names was removed) is visible there.

`install` and `remove` refuse while a sync is running, since reloading or unloading the job would stop it halfway. Run them after it ends.

`remove` keeps the sync checkout. Delete it with `git worktree remove --force` on the path above.

## Refresh and verify

The layer is the source of truth; the rest of the tree is built from it. To change Orbicient, work in a checkout of an Orbicient commit (such as `origin/main`), edit files as usual, then write the edits back into the layer and commit both:

```sh
vp run orbicient:refresh                                      # own files and patches take the edits
vp run orbicient:refresh -- --new-patch 0310-my-change.patch  # changes no patch owns yet
```

Refresh rewrites the own files and patches the edits touch, drops a patch the edits fully undo, and lists changes no layer step owns unless `--new-patch` is given.

To see a candidate on a newer T3 commit, for example to rewrite a patch that holds a sync, build it into a worktree of that commit:

```sh
git worktree add --detach ../t3-tip <T3 commit>
(cd ../t3-tip && vp i)   # the build formats and regenerates with the tree's own tools
vp run orbicient:candidate -- ../t3-tip --regenerate
```

To check that a commit is exactly its T3 parent rebuilt with its layer:

```sh
vp run orbicient:verify            # HEAD
vp run orbicient:verify -- <commit>
```

`vp run check:changed` runs verify on layered commits.

## Patch 0207: agent context budget

Patch `0207-agent-context-budget.patch` updates the byte budgets in `apps/server/src/provider/agentContextBudget.json` for Orbicient's longer agent instructions and tool names. It conflicts whenever T3 changes its own context budget. When it holds a sync, build the candidate on the new T3 commit, run `apps/server/src/provider/AgentContextBudget.test.ts` there to get the new sizes, and rewrite the patch with them.

## The phone's Wrapped page

`apps/mobile/src/features/wrapped/wrappedWebBundle.generated.json` is an own file, not a patch: T3's build of it is removed and ours is copied in. The candidate build does not regenerate it, because its packages resolve to the main checkout's sources. When a sync changes Wrapped (`apps/web/src/components/wrapped`, `packages/shared/src/wrapped*.ts`) or its translations, run `node scripts/generate-mobile-wrapped.ts` in a checkout of the result with its own dependencies installed, and write the new file back into the layer. `packages/shared/src/wrappedEveryone.ts` ships T3's usage numbers and has to stay empty here; `orbicientWrapped.test.ts` fails if they return.
