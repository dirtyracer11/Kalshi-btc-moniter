"""Audit price history from existing GitHub artifacts, not a live trading feed."""
import argparse
import hashlib
import json
import math
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile

from btc_spot_baseline import evaluate

STEP = 900
LOOKBACKS = (1, 4, 96)


def date_stamp(value):
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat()


def read_member(path, member):
    with ZipFile(path) as z:
        if z.namelist().count(member) != 1:
            raise ValueError(f"Expected one {member} member")
        return json.loads(z.read(member))


def aggregate(source):
    rows = {}
    start, end = (date_stamp(source[k]) for k in ("requestedStart", "requestedEnd"))
    if (end-start)//60 != source["expected"]:
        raise ValueError("Incorrect declared candle range")
    for row in source["candles"]:
        t, low, high, opening, closing, volume = row
        if (type(t) is not int or not start <= t < end or t%60 or t in rows
                or not all(math.isfinite(x) for x in (low,high,opening,closing,volume))
                or not 0 < low <= min(opening,closing) <= max(opening,closing) <= high
                or volume < 0):
            raise ValueError("Malformed or duplicate candle")
        rows[t] = closing
    expected_bars = list(range(((start+STEP-1)//STEP)*STEP,(end//STEP)*STEP,STEP))
    output = [(t, rows[t+STEP-60]) for t in expected_bars
              if all(k in rows for k in range(t,t+STEP,60))]
    return output, {"expectedMinutes":source["expected"],"observedMinutes":len(rows),
                    "expectedComplete15mBars":len(expected_bars),"observedComplete15mBars":len(output),
                    "firstCompleteOpenUtc":iso(output[0][0]),
                    "lastCompleteCloseUtc":iso(output[-1][0]+STEP)}


def read_price(quote):
    v = quote.get("close_dollars")
    if v is not None:
        v = float(v)
    elif type(quote.get("close")) is int:
        v = quote["close"]/100
    else:
        raise ValueError("Unknown quote units")
    if not math.isfinite(v) or not 0<=v<=1:
        raise ValueError("Invalid quote")
    return v


def compare(rows, archives, start, end):
    spot=dict(rows)
    matched=defaultdict(lambda: {"n":0,"marketCorrect":0,
              **{f"spotMomentum{k}Correct":0 for k in LOOKBACKS}})
    skipped=defaultdict(int)
    seen=set()
    for archive in archives:
        for rec in archive["records"]:
            m=rec["market"]
            t=date_stamp(m["close_time"])
            if not start < t <= end:
                continue
            if (m.get("ticker")!=rec.get("ticker") or not str(rec["ticker"]).startswith("KXBTC15M-")
                or t%STEP or m.get("result") not in ("yes","no")
                or m.get("status") not in ("settled","finalized") or m.get("is_provisional") is True):
                raise ValueError("Invalid historical contract")
            if t in seen:
                raise ValueError("Duplicate contract time")
            seen.add(t)
            signal=t-600
            last=((signal-60)//STEP)*STEP-STEP
            if not all(ts in spot for ts in range(last-max(LOOKBACKS)*STEP,last+1,STEP)):
                skipped["incompleteSpotLookback"]+=1
                continue
            c=[x for x in rec["candles"] if x["end_period_ts"]==signal]
            if len(c)!=1:
                skipped["absentOrDuplicateSignalQuote"]+=1
                continue
            bid,ask=(read_price(c[0][k]) for k in ("yes_bid","yes_ask"))
            if bid>ask:
                skipped["crossedQuote"]+=1
                continue
            result=m["result"]=="yes"
            market=bid+ask>=1
            up={k:spot[last]>=spot[last-k*STEP] for k in LOOKBACKS}
            for key in ("matched","priorDayUp" if up[96] else "priorDayDown"):
                b=matched[key];b["n"]+=1;b["marketCorrect"]+=int(market==result)
                for k in LOOKBACKS:
                    b[f"spotMomentum{k}Correct"]+=int(up[k]==result)
    return {"exclusiveStartCloseUtc":iso(start),"endCloseUtc":iso(end),"eligibleArchivedCloses":len(seen),
            "comparison":dict(matched),"skipped":dict(skipped),
            "label":"Archived Kalshi settlement; one shared set of timestamp-matched contracts"}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--spot",type=Path,required=True)
    p.add_argument("--contracts",type=Path,nargs=3,required=True)
    p.add_argument("--model-report",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    spot_source=read_member(a.spot,"spot.json")
    rows,quality=aggregate(spot_source)
    archives=[read_member(q,f"part-{i}.json") for i,q in enumerate(a.contracts,1)]
    old=json.loads(a.model_report.read_text())
    report={
      "paperOnly":True,"isContractEvidence":False,"source":"Existing Coinbase USD spot artifact, aggregated from complete one-minute bars",
      "quality":quality,"archiveZipSha256":[hashlib.sha256(q.read_bytes()).hexdigest() for q in (a.spot,*a.contracts)],
      "spotScenarios":[evaluate(rows,STEP,h,(1,4,16,96),96) for h in (1,4,96)],
      "separateArchivedContractComparison":compare(rows,archives,date_stamp(old["holdoutStart"]),
                                                   date_stamp(old["holdoutEnd"])),
      "limitations":["This is a 21-day-class sample, not the attempted 365-day download.",
                     "Overlapping spot targets are not independent. Spot baselines are not contracts.",
                     "The separated archive comparison uses settled contracts, not fill or profitability evidence.",
                     "No deployed forecast was changed."],
    }
    a.output.write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")


if __name__=="__main__":
    main()
