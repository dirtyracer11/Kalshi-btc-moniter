"""Validate public settlement metadata for archival research only."""
import json
from pathlib import Path
from datetime import datetime
def main():
    data=json.loads(Path("kalshi_markets.json").read_text())
    seen=set()
    valid=0
    rejected=[]
    for m in data["markets"]:
        try:
            ticker=m["ticker"]
            if ticker in seen:
                raise ValueError("duplicate")
            seen.add(ticker)
            start=datetime.fromisoformat(m["open_time"].replace("Z","+00:00"))
            end=datetime.fromisoformat(m["close_time"].replace("Z","+00:00"))
            if start>=end or m.get("result") not in ("yes","no"):
                raise ValueError("invalid settlement metadata")
            valid+=1
        except (ValueError,KeyError,TypeError,AttributeError) as e:
            rejected.append({"ticker":m.get("ticker"),"reason":str(e)})
    report={"valid_metadata":valid,"rejected":rejected,"historical_quotes_verified":False,"profitability_verified":False}
    Path("contract_quality.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
    if not valid:
        raise RuntimeError("No valid settlement metadata")
if __name__=="__main__":
    main()
