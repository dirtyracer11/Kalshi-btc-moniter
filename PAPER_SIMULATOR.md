# Bitcoin paper competition

No Kalshi accounts, credentials, or order placement are involved. Each strategy is an independent counterfactual simulation of the same public 15-minute market, not twelve simultaneous fills against shared depth. The original three $20 paper accounts are retained outside the competition.

| Group | Starting bankroll | Simulated position size |
| --- | ---: | --- |
| 500-single | $500 | One contract per qualifying window |
| 500-sized | $500 | Up to 5%, 2%, or 1% of equity, depending on strategy |
| 5000-sized | $5,000 | Up to 5%, 2%, or 1% of equity, depending on strategy |
| large-ticket-only | $5,000 | At least $500 principal and at most $1,000 including fees per position |

Each group holds directional/aggressive, moderate, and conservative accounts. Directional can enter every eligible window with a supported price. Moderate and conservative require stronger forecast edges and may skip even deep markets. Large-ticket accounts also skip when available cash, daily risk room, or visible depth cannot support the full minimum. The large-ticket cohort has its own $1,000 daily all-in risk cap per account. The existing $5,000 sized cohort keeps its $500 daily cap.

Read the competition in the `paperCompetition` section of `research-status/live-paper.json`. The scoreboard uses a common prospective start and counts only entries with signal times on or after that start. Older cohorts carry their existing balances and history, so this is not a clean-slate equal-capital experiment. The operating cost shown for each alternative is prorated at $27/month and is not additive across alternatives. Pending fees are tracked, but realized P&L is reported only for settled entries. Visible order book depth is not a guarantee of a real fill.

Set `pauseNewEntries` to `true` in `paper-control.json` on main to pause simulated entries. The hosted worker checks the remote flag before recording new fills and fails closed on missing or invalid control. It continues prediction tracking and settlement. Reported gate status is the last entry-time check, not an always-on health check.

Run the isolated entry-point fixture with `node --test paper_integration.test.mjs`. It covers all 12 alternatives, depth errors, a large-only fill, the pause switch, settlement across process restarts, an unavailable remote flag, recovery, and actual forecast lead time. Historical reconstruction is separate from live predictions and never creates fills.


## Read the results

- `summary.predictionScoring.paired` compares the forecast and Kalshi's market-implied direction on the same settled contracts. `summary.latest96SettledScoring` covers the most recent 96 scored settlements; `predictionCoverage.rolling24h` instead measures whether predictions arrived on time.
- In each group's account summary, `settledAfterFeesCents` excludes open positions; `pendingFeesCents` shows fees already deducted on those positions. The legacy `netPnlCents` is balance change including pending fees, not settled profit. Competition results use a shared start and separate simulated fees from allocated overhead.
- Compare strategies on their own. The directional large-only account may simulate an entry on a window where the selective readout says pass. Results from one are not evidence for the other. Neither the ledger nor the recorded Practice display confirms real-time quote freshness on a phone.

The sampler reconciles all 15 paper balances, including the three historical $20 controls, before replacing the published ledger. A mismatched cash balance, inconsistent payout, or invalid fill leaves the last verified ledger intact; a stale timestamp is not a fresh signal.
