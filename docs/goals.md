# Goals

What success is, with its number. The first one is the main one, and wins over the others.

## Household flows work
- For: the whole project
- Measure: Number of browser tests that pass in one complete smoke run.
- Command: `set -o pipefail; SMOKE_BROWSER=chrome SMOKE_PORT=18391 ./ops/smoke.sh | awk '/^ +[0-9]+ passed/ {n+=$1} END {print n+0}'`
- Today: Not measured: The run failed at its first stage with 90 passed, 3 failed on 5-second waits and 19 skipped, so the later stages never ran.
- Next step: Find why those three tests time out, or take the counts of all stages from a passing CI smoke run.
- Must not get worse: No browser test is removed, skipped or given a longer timeout only to raise the number.
