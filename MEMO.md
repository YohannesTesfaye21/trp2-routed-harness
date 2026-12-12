# Memo: should Copperline turn on copper-route?

**To:** VP of Engineering, Copperline · **About:** the model-routing plugin for our Pi coding agent · **Date:** 12 Dec 2026

## Recommendation

**Do not turn it on yet. Keep engineers pinned to the strong model (Kimi K3.1 Pro).** Fix two counting bugs in the plugin, then run a larger trial (at least 3 runs per task, on a provider that isn't overloaded) before deciding.

## Why

We ran the same 5 real bug-fix tasks three ways. All runs were free; costs are what the same tokens would cost at published prices.

| Setup | Tasks fixed | Cost per fixed task | Typical time per task |
|---|---|---|---|
| A: always the strong model | 2 of 5 | $0.17 | 9 min |
| B: always the cheap model | 0 of 5 | none fixed | 1.4 min |
| Best: copper-route deciding | 1 of 5 | $0.31 | 10 min |

- **The router saved nothing.** A bug kept it from ever moving work to the cheap model, so "Best" was really "strong model at higher effort". It was neither cheaper nor better than A.
- **The cheap model alone is not an option.** It was 9 times cheaper but fixed nothing.
- **The provider was the bigger problem.** Our free access to the strong model was overloaded for the whole trial. About half of all strong-model requests failed, and most runs were ended by repeated provider errors rather than finishing. With one run per task, a 1-task difference between A and Best is within chance.

## What we would get after the fix

The plugin's own cost check said that moving to the cheap model would have paid off on 81 of 90 decisions. That points to real savings once the router can act on it. But that figure is an estimate that was never checked against a real bill, so we should not count on it yet.

## What it costs to try

- Engineering: about one day to fix the two bugs (FAILURES.md, F-1 and F-2) and add a fallback to the cheap model when the strong model's provider is overloaded (F-3).
- Trial: 15 or more runs, about 3 hours, and under $5 at published prices.

## What an engineer sees when it is on

Nothing changes in how they work. Pi picks the model per step; `/route` explains the last decisions in plain words. Every decision is logged with its reason and its cost, and each task ends with a receipt (models used, cost, cache hit rate).

## How to turn it off

Type `/route off` in Pi (or set `ROUTER_OFF=strong` for scripted runs). That pins the strong model at once. To remove it completely, start Pi without the plugin.

Details: RESULTS.md (figures), FAILURES.md (what went wrong), CLAIMS.md (how sure we are), KNOWN_GAPS.md (limits).
