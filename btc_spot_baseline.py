"""Offline Bitcoin spot benchmarks. Exchange candles are never Kalshi outcomes."""
import argparse
import csv
import hashlib
import json
import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from statistics import median, pstdev

SOURCE = {
    "daily": "https://github.com/coinmetrics/data/blob/master/README.md",
    "15minute": "https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles",
}


def ingest(path, mode, as_of, extension=None):
    step = 86400 if mode == "daily" else 900
    seen, rows, first, last, blank, future = set(), [], None, None, 0, 0
    with path.open(newline="") as f:
        for row in csv.DictReader(f):
            if mode == "daily":
                stamp = datetime.fromisoformat(row["time"]).replace(tzinfo=timezone.utc)
                raw = row["PriceUSD"]
            else:
                stamp = datetime.fromtimestamp(int(row["timestamp"]), timezone.utc)
                raw = row["close"]
            t = int(stamp.timestamp())
            if t % step or t in seen:
                raise ValueError("Duplicate or off-grid timestamp")
            seen.add(t)
            first = min(first or t, t)
            last = max(last or t, t)
            if not raw:
                blank += 1
                continue
            p = float(raw)
            if not math.isfinite(p) or p <= 0:
                raise ValueError("Invalid price")
            # Coinbase timestamps label candle opens. Model availability is
            # delayed until close for both inputs, conservatively for daily data.
            if t + step > as_of:
                future += 1
                continue
            rows.append((t, p))
    base_price_count=len(rows)
    extension_sha=None
    appended=0
    if extension is not None:
        if mode != "daily":
            raise ValueError("Coin Metrics API extension is for daily mode only")
        extension_sha=hashlib.sha256(extension.read_bytes()).hexdigest()
        j=json.loads(extension.read_text())
        if j.get("next_page_token") or j.get("next_page_url"):
            raise ValueError("Incomplete extension: fetch all pages")
        archived=dict(rows)
        extension_seen=set()
        overlap=False
        for row in j["data"]:
            if row.get("asset")!="btc" or not row["time"].endswith("Z"):
                raise ValueError("Wrong extension asset or timezone")
            dt=datetime.fromisoformat(row["time"].replace("Z","+00:00"))
            t=int(dt.timestamp())
            if t%step or dt.microsecond or t in extension_seen:
                raise ValueError("Duplicate or off-grid API timestamp")
            extension_seen.add(t)
            v=float(row["PriceUSD"])
            if not math.isfinite(v) or v<=0:
                raise ValueError("Invalid extension price")
            if t in archived:
                if not math.isclose(v,archived[t],rel_tol=1e-10):
                    raise ValueError("Source prices disagree on overlap")
                overlap=True
            elif t>rows[-1][0] and t+step<=as_of:
                archived[t]=v
                appended+=1
        if not overlap:
            raise ValueError("No overlap to validate API extension")
        rows=list(archived.items())
    rows.sort()
    if len(rows) < 200:
        raise ValueError("Not enough completed price observations")
    expected = (rows[-1][0] - rows[0][0]) // step + 1
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat()
    return rows, step, {
        "archiveStart": iso(first), "archiveEnd": iso(last),
        "firstPriceLabel": iso(rows[0][0]), "lastPriceLabel": iso(rows[-1][0]),
        "sourceRows": len(seen), "unpricedRows": blank, "unfinishedRowsExcluded": future,
        "prices": len(rows), "archivePricedRows": base_price_count, "apiPricesAdded": appended,
        "apiExtensionSha256": extension_sha, "missingLabelsInsidePriceRange": expected-len(rows),
        "inputSha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def summarize(cases, names):
    n = len(cases)
    return {
        "n": n,
        "upCount": sum(c[2] > 0 for c in cases),
        "flatCount": sum(c[2] == 0 for c in cases),
        "accuracyCounts": {
            k: sum((c[2] > 0) == c[3][k] for c in cases if c[2] != 0) for k in names
        },
        "medianAbsoluteMovePct": round(median(abs(c[2]) for c in cases)*100, 5) if n else None,
    }


def evaluate(rows, step, horizon, lookbacks, trend):
    names = ["always_up", "always_down"] + [
        f"{direction}_{k}" for k in lookbacks for direction in ("momentum", "reversal")
    ]
    prices = [row[1] for row in rows]
    ts = [row[0] for row in rows]
    # Positive trailing volatility only. Freeze median regime boundary on train.
    cutoff = ts[len(rows)*7//10] + step
    cases = []
    for i in range(trend, len(rows)-horizon):
        if ts[i+horizon]-ts[i-trend] != (trend+horizon)*step:
            continue  # No synthetic/forward-filled observations.
        p = prices[i]
        m = {k: p >= prices[i-k] for k in lookbacks}
        votes = {"always_up": True, "always_down": False}
        for k in lookbacks:
            votes[f"momentum_{k}"] = m[k]
            votes[f"reversal_{k}"] = not m[k]
        prior = prices[i-trend:i+1]
        vol = pstdev(math.log(b/a) for a,b in zip(prior, prior[1:]))
        change = prices[i+horizon]/p-1
        trend_label = "rising" if p >= prior[0] else "falling"
        drawdown = p/max(prior)-1
        cases.append((ts[i]+step, ts[i+horizon]+step, change, votes, vol, trend_label, drawdown))
    train = [c for c in cases if c[1] < cutoff]
    hold = [c for c in cases if c[0] >= cutoff]
    if not train or not hold:
        raise ValueError("Insufficient contiguous train or holdout observations")
    # Score is balanced by using identical cases and excluding ties for each rule.
    train_score = summarize(train, names)
    best = max(names, key=lambda k: train_score["accuracyCounts"][k])
    boundary = median(c[4] for c in train)
    strata = defaultdict(list)
    for c in hold:
        t = datetime.fromtimestamp(c[0], timezone.utc)
        strata["trend:"+c[5]].append(c)
        strata["volatility:"+("higher" if c[4] >= boundary else "lower")].append(c)
        strata["drawdown:"+("at_least_10_pct" if c[6] <= -.10 else "below_10_pct")].append(c)
        strata["weekday:"+str(t.weekday())].append(c)
        if step < 86400:
            strata[f"utc_session:{(t.hour//6)*6:02d}h"].append(c)
    return {
        "horizonBars": horizon, "horizonMinutes": horizon*step//60,
        "holdoutStartsAtUtc": datetime.fromtimestamp(cutoff,timezone.utc).isoformat(),
        "embargoedCases": len(cases)-len(train)-len(hold),
        "trainSelectedRule": best, "train": train_score, "holdout": summarize(hold, names),
        "holdoutScenarios": {k:summarize(v, names) for k,v in sorted(strata.items())},
        "trainingVolatilityMedian": boundary,
    }


def contract_context(rows, ledger):
    """Descriptive overlap only: compare both existing forecast calls by spot regime."""
    spot=dict(rows)
    bins=defaultdict(lambda: {"windows":0,"modelCorrect":0,"marketCorrect":0})
    unmatched=0
    observations=ledger["observations"]
    for o in observations.values():
        p,m=o.get("p"),o.get("marketProbability")
        y=o.get("predictionOutcome")
        if y not in ("yes","no") or not all(isinstance(x,(float,int)) and 0<=x<=1 for x in (p,m)):
            continue
        if not (o["signal"] <= o["observedAt"] <= o["signal"]+240 < o["close"]):
            continue
        # Require a full previous day of contiguous candles. Their close, not
        # their open label, must precede the signal by at least one minute.
        last=((o["signal"]-60)//900)*900-900
        if not all(k in spot for k in range(last-96*900,last+1,900)):
            unmatched+=1
            continue
        prev=spot[last-96*900]
        tag="prior_day_up" if spot[last]>=prev else "prior_day_down"
        for k in ("all_matched",tag):
            b=bins[k];b["windows"]+=1
            b["modelCorrect"]+=int((p>=.5)==(y=="yes"))
            b["marketCorrect"]+=int((m>=.5)==(y=="yes"))
    return {"comparison":"Descriptive stratification of settled contracts; not a trained challenger",
            "matched":dict(bins),"unmatchedForSpotCoverage":unmatched}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input", type=Path, required=True)
    p.add_argument("--extension",type=Path,help="Optional Coin Metrics API continuation JSON")
    p.add_argument("--mode", choices=SOURCE, required=True)
    p.add_argument("--through", type=date.fromisoformat, required=True,
                   help="Last complete UTC day to admit")
    p.add_argument("--contract-ledger",type=Path,help="Optional paper ledger overlap for 15-minute spot only")
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    as_of = int(datetime.combine(args.through+timedelta(days=1), datetime.min.time(), timezone.utc).timestamp())
    rows,step,quality = ingest(args.input,args.mode,as_of,args.extension)
    daily = args.mode == "daily"
    report = {
        "paperOnly": True, "isContractEvidence": False,
        "source": SOURCE[args.mode], "mode": args.mode, "throughUtcDay": str(args.through),
        "quality": quality,
        "scenarios": [evaluate(rows,step,h,(1,3,7,30) if daily else (1,4,16,96),30 if daily else 96)
                      for h in ((1,7,30) if daily else (1,4,96))],
        "limitations": [
            "Spot direction, not a contract forecast, fill, edge, or P&L.",
            "Holdout dates remain chronological; cases for longer horizons overlap.",
            "Scenarios are descriptive strata, not validated standalone strategies.",
            "No filling missing timestamps, and no retroactive use in the live model.",
            "Flat outcomes are counted separately and excluded from accuracy denominators.",
        ],
    }
    if args.contract_ledger:
        if daily:
            p.error("--contract-ledger requires 15minute candles")
        report["contractContext"]=contract_context(rows,json.loads(args.contract_ledger.read_text()))
    args.output.write_text(json.dumps(report, indent=2, allow_nan=False)+"\n")


if __name__ == "__main__":
    main()
