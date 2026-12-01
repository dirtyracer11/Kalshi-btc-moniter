"""Download completed Coinbase BTC-USD 15-minute candles to CSV."""
import argparse
import csv
import json
import time
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.parse import urlencode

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
    for lo in range(start,end,250*900):
        hi=min(end,lo+250*900)
        params=urlencode({"start":datetime.fromtimestamp(lo,timezone.utc).isoformat(),"end":datetime.fromtimestamp(hi,timezone.utc).isoformat(),"granularity":900})
        req=Request("https://api.exchange.coinbase.com/products/BTC-USD/candles?"+params,headers={"User-Agent":"btc-history-research/1.0"})
        with urlopen(req,timeout=30) as r:
            data=json.load(r)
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
            with urlopen(req,timeout=30) as response:
                data=json.load(response)
            for candle in data:
                t=int(candle[0])
                if t in expected:
                    rows[t]=float(candle[4])
            time.sleep(0.5)
        time.sleep(2)
    missing=sorted(expected-rows.keys())
    if missing:
        # Keep only the longest genuine contiguous segment; never fill gaps.
        boundaries=[start-900]+missing+[end]
        lo,hi=max(zip(boundaries,boundaries[1:]),key=lambda pair:pair[1]-pair[0])
        kept={t:v for t,v in rows.items() if lo<t<hi}
        print(f"Missing {len(missing)} candles; retained {len(kept)} of {len(expected)} contiguous observations",flush=True)
        if len(kept)<max(3000,int(.8*len(expected))):
            raise RuntimeError("Insufficient contiguous coverage; refusing research")
        rows=kept
    with open(a.output,"w",newline="") as f:
        w=csv.writer(f)
        w.writerow(["timestamp","close"])
        w.writerows(sorted(rows.items()))
    print(f"Saved {len(rows)} completed candles to {a.output}")

if __name__=="__main__":
    main()
