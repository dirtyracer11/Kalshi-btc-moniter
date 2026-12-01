"""Offline data quality diagnostics; no trading."""
import csv,json,math
from pathlib import Path
def main():
    with open("history.csv") as f:
        rows=list(csv.DictReader(f))
    t=[int(r["timestamp"]) for r in rows]
    assert len(t)>=3000 and all(x%900==0 for x in t)
    assert all(b>a for a,b in zip(t,t[1:]))
    assert all(math.isfinite(float(r["close"])) and float(r["close"])>0 for r in rows)
    expected=(t[-1]-t[0])//900+1
    report={"observed":len(t),"missing_inside_span":expected-len(t),"coverage":len(t)/expected}
    assert report["coverage"]>=.8
    Path("data_quality.json").write_text(json.dumps(report,indent=2))
    print(report)
if __name__=="__main__":
    main()
