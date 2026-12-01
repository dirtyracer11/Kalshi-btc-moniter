"""Read-only historical market candle archive. No execution or trading signals."""
import json
import time
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from collect_kalshi import get

def main():
    source=json.loads(Path("kalshi_markets.json").read_text())
    records=[]
    errors=[]
    for market in source["markets"][:200]:
        ticker=market["ticker"]
        try:
            start=int(datetime.fromisoformat(market["open_time"].replace("Z","+00:00")).timestamp())
            end=int(datetime.fromisoformat(market["close_time"].replace("Z","+00:00")).timestamp())
            if end<=start:
                raise ValueError("Invalid market window")
            params={"start_ts":max(start,end-86400),"end_ts":end,"period_interval":1}
            try:
                data=get("/series/"+source["series"]+"/markets/"+ticker+"/candlesticks",params)
            except HTTPError as exc:
                if exc.code!=404:
                    raise
                data=get("/historical/markets/"+ticker+"/candlesticks",params)
            candles=data["candlesticks"]
            seen=set()
            for candle in candles:
                stamp=int(candle["end_period_ts"])
                if stamp in seen or not params["start_ts"]<=stamp<=end:
                    raise ValueError("Duplicate or out-of-window candle")
                seen.add(stamp)
            if not candles:
                raise ValueError("No historical candles")
            records.append({"ticker":ticker,"market":market,"candles":candles})
        except (HTTPError,ValueError,KeyError,TypeError) as exc:
            errors.append({"ticker":ticker,"error":str(exc)})
        time.sleep(.5)
    report={"markets_with_candles":len(records),"errors":errors,"records":records,"execution_prices_verified":False,"profitability_verified":False}
    Path("contract_prices.json").write_text(json.dumps(report,indent=2))
    print(json.dumps({k:v for k,v in report.items() if k!="records"},indent=2))
    if not records:
        raise RuntimeError("No historical contract candles verified")

if __name__=="__main__":
    main()
