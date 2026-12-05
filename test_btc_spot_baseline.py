import csv
import json
import tempfile
import unittest
from pathlib import Path

from btc_spot_baseline import contract_context, evaluate, ingest


class SpotBaselineTests(unittest.TestCase):
    def test_time_split_and_gap_exclusion(self):
        rows = [(i * 900, 100 + i) for i in range(600) if i != 200]
        s = evaluate(rows, 900, 4, (1, 4), 8)
        self.assertEqual(s["trainSelectedRule"], "always_up")
        self.assertGreater(s["embargoedCases"], 0)
        self.assertEqual(s["holdout"]["n"], s["holdout"]["upCount"])
        self.assertEqual(s["holdout"]["accuracyCounts"]["reversal_4"], 0)

    def test_coinbase_open_needs_completed_candle(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "spot.csv"
            with file.open("w") as f:
                w = csv.writer(f)
                w.writerow(("timestamp", "close"))
                w.writerows((i * 900, 100+i) for i in range(210))
            rows, step, q = ingest(file, "15minute", 209 * 900)
            self.assertEqual((len(rows), step, q["unfinishedRowsExcluded"]), (209, 900, 1))
            file.write_text(file.read_text()+"0,100\n")
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                ingest(file, "15minute", 209*900)

    def test_contract_uses_only_completed_pre_signal_spot(self):
        signal=100*900+300
        rows=[(i*900,100+i) for i in range(100)] + [(100*900,1)]
        observation={"signal":signal, "observedAt":signal+5,"close":signal+600,
                     "p":.7,"marketProbability":.4,"predictionOutcome":"yes"}
        context=contract_context(rows,{"observations":{"fixture":observation}})
        self.assertEqual(context["matched"]["prior_day_up"],
                         {"windows":1,"modelCorrect":1,"marketCorrect":0})
        self.assertEqual(contract_context(rows[4:],{"observations":{"fixture":observation}})
                         ["unmatchedForSpotCoverage"],1)

    def test_daily_extension_must_match_archive(self):
        from datetime import date, timedelta
        with tempfile.TemporaryDirectory() as d:
            file, ext = Path(d) / "spot.csv", Path(d) / "more.json"
            dates = [str(date(2025,1,1)+timedelta(days=i)) for i in range(201)]
            file.write_text("time,PriceUSD\n"+"\n".join(f"{t},{100+i}" for i,t in enumerate(dates))+"\n")
            def row(t, p):
                return {"asset":"btc","time":t+"T00:00:00.000000000Z","PriceUSD":p}
            ext.write_text(json.dumps({"data":[row(dates[-1],"300"),row("2025-07-21","301")]}))
            rows, _, q = ingest(file,"daily",1800000000,ext)
            self.assertEqual((len(rows),q["apiPricesAdded"],q["missingLabelsInsidePriceRange"]), (202,1,0))
            ext.write_text(json.dumps({"data":[row(dates[-1],"301")]}))
            with self.assertRaisesRegex(ValueError,"disagree"):
                ingest(file,"daily",1800000000,ext)


if __name__ == "__main__":
    unittest.main()
