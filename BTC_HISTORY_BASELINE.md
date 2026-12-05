# Bitcoin history baseline (research only)

The long Bitcoin series is market context, not historical Kalshi data. The [Coin Metrics daily archive](https://github.com/coinmetrics/data) starts on 2009-01-03, but its first USD price is 2010-07-18. The [Coin Metrics API](https://docs.coinmetrics.io/api) continuation is checked against the overlapping archive price before merging. On-chain records before the first price are not labeled as Up or Down. Both input hashes and coverage are in the report.

- [Daily spot baseline](research-status/btc-spot-daily-baseline.json): 1-, 7-, and 30-day horizons; up/down controls, trend and reversal, trailing volatility, recent drawdown, and weekdays. Thresholds and the rule selector are fitted only on the early sample. The later test uses an embargo: results must be known before the test starts to enter training. Longer horizons overlap, so counts are not independent trials.
- [Existing Kalshi model research](contract_spot_research_2026-12-01.json): 1,992 valid BTC 15-minute contracts out of 2,016 expected in the dated 21-day spot-linked sample. This is distinct from the daily price baseline and from the ongoing [paper ledger](research-status/live-paper.json). Keep the [retrospective reconstruction](research-status/historical-missed-reconstruction.json) separate from predictions recorded before settlement.
- 15-minute USD spot bars, when available, can be evaluated by the same standalone script at 15 minutes, one hour, and one day. Before any new spot feature is used in the paper predictor, evaluate it against the same contracts as the existing predictor and the market benchmark, timestamp each feature before the prediction, and validate on new windows. No model promotion is part of this baseline.

Replay with an archived Coin Metrics BTC CSV and the corresponding continuation JSON (input hashes recorded):
```sh
python btc_spot_baseline.py --mode daily --input btc.csv --extension continuation.json --through 2026-12-04 --output baseline.json
python -m unittest -v test_btc_spot_baseline.py
```

## Verified intraday sample

[Intraday baseline](research-status/btc-spot-intraday-baseline.json) aggregates all 30,360 observed Coinbase minute candles into 2,024 complete 15-minute bars (November 1–22, 2026 UTC). The attempted 365-day direct Coinbase download was blocked in the execution environment, so this report uses the existing [spot artifact](https://github.com/dirtyracer11/Kalshi-btc-moniter/actions/runs/46800286863/artifacts/15565058962) and [three archived contract parts](https://github.com/dirtyracer11/Kalshi-btc-moniter/actions/runs/46785840644). Digests of the exact ZIP files are in the report. The separate historical contract comparison uses the same close boundary as the prior model's holdout and only uses spot bars completed before each contract's recorded signal. This sample was previously examined, so neither the historical comparison nor the standalone spot results are a fresh test of a new model.

To replay, pass the downloaded spot ZIP to `btc_intraday_artifact.py --spot`, the part-1, part-2 and part-3 ZIPs in order to `--contracts`, the pinned `contract_spot_research_2026-12-01.json` to `--model-report`, and an output destination with `--output`.
