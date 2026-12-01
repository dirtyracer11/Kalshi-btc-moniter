"""Archive public settled market metadata for offline research; no order endpoints."""
import argparse
import json
import time
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.parse import urlencode
from datetime import datetime, timezone

BASE="https://external-api.kalshi.com/trade-api/v2"

def get(path, params):
    url=BASE+path+"?"+urlencode(params)
    with urlopen(Request(url,headers={"User-Agent":"offline-market-research/1.0"}),timeout=30) as response:
        return json.load(response)

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--series",default="KXBTC15M")
    p.add_argument("--pages",type=int,default=10)
    p.add_argument("--output",default="kalshi_markets.json")
    a=p.parse_args()
    if not 1<=a.pages<=100:
        p.error("pages must be 1 to 100")
    records={}
    cursors=set()
    cursor=""
    for _ in range(a.pages):
        params={"series_ticker":a.series,"status":"settled","limit":100}
        if cursor:
            params["cursor"]=cursor
        data=get("/markets",params)
        for m in data["markets"]:
            ticker=m.get("ticker")
            if not ticker or not ticker.startswith(a.series+"-"):
                raise ValueError("Unexpected market ticker")
            records[ticker]=m
        cursor=data.get("cursor") or ""
        if not cursor:
            break
        if cursor in cursors:
            raise ValueError("Repeated pagination cursor")
        cursors.add(cursor)
        time.sleep(.5)
    result={"retrieved_at":datetime.now(timezone.utc).isoformat(),"series":a.series,"source":BASE+"/markets","pagination_complete":not bool(cursor),"next_cursor":cursor,"market_count":len(records),"binary_results":sum(m.get("result") in ("yes","no") for m in records.values()),"historical_quotes_verified":False,"markets":list(records.values())}
    Path(a.output).write_text(json.dumps(result,indent=2))
    print(json.dumps({k:v for k,v in result.items() if k!="markets"},indent=2))
    if not records:
        raise RuntimeError("No markets returned; verify series and API coverage")

if __name__=="__main__":
    main()
