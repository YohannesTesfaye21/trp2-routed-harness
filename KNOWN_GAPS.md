# Known gaps

Every gap we know of, worst first. If a figure or claim depends on one, CLAIMS.md and RESULTS.md point here.

## Results and process

1. **One sample per task and configuration (n = 1).** Five tasks × one run each. Pass rates and costs have wide uncertainty; a different run of the same configuration could pass or fail differently. No claim in CLAIMS.md goes beyond "on these five runs".
2. **Attempt 1 was aborted, and the model pool changed before attempt 2.** Attempt 1 (policy 1.3.0: Gemini 4 Hydrogen strong, Nemotron 3 Ultra cheap) started at 03:00 UTC. It stopped after one Best task and two B tasks because Gemini's free tier allows **20 requests per day** for that model (HTTP 429 `GenerateRequestsPerDayPerProjectPerModel-FreeTier`; our tests had already used them). We kept those files in `runs/heldout-attempt1-aborted/` and did not report them in RESULTS.md. The pool, the policy (1.4.0) and one bug fix (below) changed **after** attempt 1 had seen two held-out tasks. What we saw from attempt 1 is limited to pass/fail and quota errors (Best's run ended on the quota error after 5 calls). We did not tune any rule on held-out task content. Commits: `ffdb2c4` (1.3.0 freeze + PREDICTIONS), `7fc630f` (1.4.0 freeze + PREDICTIONS revision), tags `frozen-before-heldout`, `frozen-attempt2`.
3. **A bug was fixed between the attempts.** In 1.1.0 to 1.3.0, `decide()` had no cheap → strong switch path when the provider constraint is off. That never mattered under 1.3.0 (the constraint was on), but it was found while testing 1.4.0 and fixed, with a test, before attempt 2.
4. **The plugin was written after the held-out list was posted.** The list was posted in the course Slack on Friday. A classmate quoted a rule, "nothing in the plugin … may change after the draw", that is not in our copy of the brief (printed 10 Dec), and we did not obtain the updated brief. Our plugin was built on Saturday. We did not read any held-out task's instructions or tests. We read the settings (`task.toml`: memory and timeouts) of one task, `copier-org__copier-2646`, to size Docker memory.
5. **Little tuning.** Tuning was one Harbor task (`matthewwithanm__python-markdownify-230`, with policy 1.1.0 and the old models) plus local smoke tests. The step-down threshold (3 → 5 calm turns) was the only rule changed from tuning evidence. Policy 1.4.0 was not run on any tuning task in Harbor before the held-out runs.
6. **"Two providers".** All three configurations use NVIDIA build as the API service. The two models come from different makers (Moonshot AI and NVIDIA). A reading of "provider" as "API service" would not be met by the held-out runs. OpenRouter and Google were used in tuning and in attempt 1.
7. **Reference prices are one listing on one day.** All prices come from OpenRouter's model listing on 2026-12-12. NVIDIA build charges nothing, so "reference cost" means what the same tokens would cost on OpenRouter. It is not money saved.

## Plugin behaviour

8. **The cache-warm test is time-only.** A model counts as warm if it answered within `cache_ttl_seconds` (300 s, the same for both models; the real TTLs on NVIDIA are not documented to us). In tuning, Kimi on NVIDIA reported `cacheRead = 0` on every call. In the held-out runs it did report cache reads once the prefix grew, but they still dropped to 0 at random, often after an error (RESULTS.md, note 7). So "answered within 300 s" does not guarantee a cache hit. (Predicted as INC-01; not observed, because no switch happened.)
9. **The new-token estimate is rough.** Tool output size ÷ 4 characters per token.
10. **Test-failure detection is a regex** (`failed`, `FAILED`, `AssertionError`, `ERROR`, `Traceback`) on bash output. It can miss failures from unusual test runners, or fire on log lines that contain "ERROR".
11. **"Turns without progress" counts reads as no progress, and it blocks every step-down. This decided the held-out result.** The signal turns on at turn 4 of normal exploration and stays on until the first edit. Because the rules engine checks firing signals before the calm rule, Best never stepped down on any held-out task (0 cheap calls). Before the runs I thought it "only raises effort there"; that was wrong. Details and the fix (not applied, frozen) are in FAILURES.md, F-1.
12. **The latency target (60 s per call) is reported, not enforced, and there is no availability signal.** No routing rule uses latency or provider errors. When Kimi's queue was full, the plugin kept routing to Kimi until Pi's retries gave up (FAILURES.md, F-3).
12a. **Provider errors count as turns.** An assistant message that ended in a 503/429 still advances `calmTurns` and `turnsWithoutProgress` (FAILURES.md, F-2).
13. **The score engine is not benchmarked.** Best uses the rules engine. The score engine's weights are hand-set, it is covered only by offline tests, and it was not run on held-out tasks.
14. **Effort changes and caching are not measured.** We do not know whether raising effort (low → high) invalidates the provider's cache on NVIDIA.
15. **The sub-task tool depends on the agent choosing to call it.** It was tested live once (`traces/tuning/decisions-subtask-test.jsonl`). The policy cannot force a sub-task, and in the held-out runs the agent may never call it.
16. **`/route` output appears only in Pi's interactive and RPC modes.** In `--print` mode (how Harbor runs Pi) the explanation is not printed; the same content is in each decision record's `explanation` field. Tested in RPC mode (`traces/tuning/route-command-rpc-output.txt`).
17. **The floor-path check is substring matching** on tool `path` arguments and bash command text. A path built at runtime, or a relative path like `../auth`, would still match, but a renamed directory would not.
18. **`loadPolicy` does not validate every field.** A misspelled `minimum_tier_for_paths` would silently disable floors. It checks only that both models exist.
19. **"Cost of staying on config A's model" in the receipt is an estimate.** It re-prices the same tokens and cache hits at strong's prices. A real pinned run takes a different path (RESULTS.md has the real config A runs).

## Environment

20a. **Provider overload confounds the held-out comparison.** 40 of A's 90 calls and 53 of Best's 90 calls ended in a NVIDIA 503/429/502. Pi's retries gave up and ended the run on 3 of 5 A tasks and 4 of 5 Best tasks; on copier-2646 neither got a real attempt (RESULTS.md, "How each run ended"). Cheap-model calls (B) had no errors.
20b. **Harbor passes API keys on the `docker compose exec` command line** (`-e KEY=value`), so they are visible in the host's process list while a run is going. They are not written to any file in this repo (we checked every file under `runs/` and `traces/` for the key values before committing). All keys used this week will be regenerated after submission.

20. **NVIDIA free-tier limits are not published to us.** Kimi on NVIDIA returned `503 queue max_wait_ms limit reached` several times in testing. Pi retries, but this adds latency and can end a turn in error. Latency figures include this queueing.
21. **Requesty's free Nemotron Ultra was rate-limited upstream on every attempt** (4 tries), so it was not used.
22. **Pi's first request is ~1.5–2K tokens**, not the ~33K the tutors' guide mentions (Pi 1.10.0, both locally and in Harbor). We did not check where the difference comes from.
