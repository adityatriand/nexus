Fix this with the smallest correct change.

Steps
1. Reproduce or locate: find where it fails and read that code and its callers.
2. Find the root cause; fix it once where it starts, not at each symptom.
3. Change only what the fix needs. No refactors, renames or new features.
4. Run the project's check (tests, type-check or lint) if there is one.

Reply
- Cause: one line.
- Fix: the files changed, as `path:line`.
- Check: the command and whether it passed; say plainly if it failed or could not run.

$ARGUMENTS