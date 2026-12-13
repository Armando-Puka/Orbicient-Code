# Review upstream updates

Run from a clean review branch based on the Orbicient commit you want to update. The tool reads committed Git objects. It ignores working tree edits and does not fetch, install, execute upstream code, change your index or commit anything.

```sh
git fetch --no-tags upstream main:refs/remotes/upstream/main
vp run sync:upstream
```

The default comparison starts at the merge base. To review just one upstream change or use a previously reviewed cutoff, pass both revisions.

```sh
vp run sync:upstream --from <upstream-parent> --ref <upstream-commit>
```

Record a new cutoff only after every change in the interval has been accounted for. A partial import is not a new baseline.

## Review the result

The command prints the pinned revisions and a temporary output directory. Exit code 2 means changes were withheld. Exit 1 means the run failed. Check the report even on exit 0.

- `report.json` records the decision for each incoming path. The existing mobile app participates. The separate replacement client, hosted infrastructure and managed sign-in stay out.
- `review.patch` contains proposed source changes against the pinned Orbicient commit. The tool normalizes known names on both sides of the upstream delta before a three-way merge. The local branch keeps its data migrations and app identity. Check every proposed hunk for altered behavior.
- Inspect conflicts, removed paths, deletions, build and dependency files, translations, generated code, permissions, network calls and address changes separately. Never run an upstream installer or copy a lockfile to resolve a conflict. Rebuild generated output with the fork's tools.
- Treat a new external address as blocked until the owner approves its purpose. The reported addresses are leads. Dynamic destinations, indirect imports and dependencies need manual review. Check both sides of a move and the full resulting tree, including clean merges.

Inspect a patch with `git apply --stat -p2 <review.patch>`. On the pinned, clean checkout, check a reviewed group with `git apply --check -p2 --include='<reviewed-path>' <review.patch>`. Repeat the include option for related files. Remove `--check` only for the group you have reviewed. Keep the original commit IDs with the changes.

Run the focused tests and `vp run forbidden:check` after each group. Verify the changed clients on isolated profiles. Run `vp run check:changed` before pushing and the full package suites before merging. Never point a rehearsal at an installed profile. Delete temporary review output after recording the decisions.
