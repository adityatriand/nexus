Review this, read-only. Do not edit files and do not praise the code.

Look for, in this order
1. Bugs: wrong logic, unhandled errors or empty values, off-by-one, race conditions.
2. Security: unvalidated input, secrets in code or logs, unsafe paths or shell commands.
3. Breakage: callers, types or data the change no longer fits.
4. Missing checks: risky logic with no test.

Reply with at most 5 bullets, most serious first:
`path:line` — what is wrong — why it matters — the fix in one line.
If nothing is wrong, say "No issues found" and what you checked.

$ARGUMENTS