"""Download completed Coinbase BTC-USD 15-minute candles to CSV."""
import argparse
import csv
import json
import time
import math
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.parse import urlencode

def fetch(req):
    for attempt in range(4):
        try:
            with urlopen(req, timeout=15) as response:
                return json.load(response)
        except (URLError, TimeoutError, OSError) as exc:
            if isinstance(exc, HTTPError) and exc.code not in (429, 500, 502, 503, 504):
                raise
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--days",type=int,default=90)
    p.add_argument("--output",default="history.csv")
    a=p.parse_args()
    if not 1<=a.days<=365:
        p.error("days must be 1 to 365")
    end=int(time.time())//900*900-4*900
    start=end-a.days*86400
    rows={}
    if Path(a.output).exists():
        with open(a.output,newline="") as f:
            for row in csv.DictReader(f):
                t,p=int(row["timestamp"]),float(row["close"])
                if start<=t<end and t%900==0 and math.isfinite(p) and p>0:
                    rows[t]=p
    print(f"Reusing {len(rows)} cached candles",flush=True)
    for lo in range(start,end,250*900):
        hi=min(end,lo+250*900)
        if all(t in rows for t in range(lo,hi,900)):
            continue
        params=urlencode({"start":datetime.fromtimestamp(lo,timezone.utc).isoformat(),"end":datetime.fromtimestamp(hi,timezone.utc).isoformat(),"granularity":900})
        req=Request("https://api.exchange.coinbase.com/products/BTC-USD/candles?"+params,headers={"User-Agent":"btc-history-research/1.0"})
        data=fetch(req)
        for candle in data:
            t=int(candle[0])
            if start<=t<end:
                rows[t]=float(candle[4])
        time.sleep(0.3)
    expected=set(range(start,end,900))
    for attempt in range(3):
        missing=sorted(expected-rows.keys())
        if not missing:
            break
        print(f"Retry {attempt+1}: {len(missing)} missing candles",flush=True)
        for lo in missing:
            if lo in rows:
                continue
            hi=min(end,lo+100*900)
            params=urlencode({"start":datetime.fromtimestamp(lo,timezone.utc).isoformat(),"end":datetime.fromtimestamp(hi,timezone.utc).isoformat(),"granularity":900})
            req=Request("https://api.exchange.coinbase.com/products/BTC-USD/candles?"+params,headers={"User-Agent":"btc-history-research/1.0"})
            data=fetch(req)
            for candle in data:
                t=int(candle[0])
                if t in expected:
                    rows[t]=float(candle[4])
            time.sleep(0.5)
        time.sleep(2)
    missing=sorted(expected-rows.keys())
    print(f"Missing {len(missing)} candles; retained {len(rows)} genuine observations",flush=True)
    if len(rows)<max(1,int(.8*len(expected))):
        raise RuntimeError("Insufficient historical coverage")
    with open(a.output+".tmp","w",newline="") as f:
        w=csv.writer(f)
        w.writerow(["timestamp","close"])
        w.writerows(sorted(rows.items()))
    os.replace(a.output+".tmp",a.output)
    print(f"Saved {len(rows)} completed candles to {a.output}")

if __name__=="__main__":
    main()
