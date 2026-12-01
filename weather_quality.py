"""Report meteorological data quality without financial or wagering outputs."""
import json
from pathlib import Path
from datetime import datetime, timezone
import math

def summarize(sources, verification, imagery):
    coverage={}
    for city,record in sources.items():
        coverage[city]={"sources_available":len(record["retrieved"]),
                        "failed_sources":record["errors"]}
    scores={}
    for key,row in verification.get("scores",{}).items():
        if row["n"]<=0 or not math.isfinite(row["mae"]) or row["mae"]<0:
            raise ValueError("Invalid verification score: "+key)
        scores[key]={"samples":row["n"],"mae":row["mae"],
                     "bias":row["bias"],"paired_samples":row.get("paired_n",0)}
    return {"generated_at":datetime.now(timezone.utc).isoformat(),
            "coverage":coverage,"scores":scores,
            "forecast_rows":verification.get("forecast_rows",0),
            "observation_rows":verification.get("observation_rows",0),
            "imagery":imagery,
            "limitations":"Source availability does not establish forecast accuracy. Scores are not comparable across different variables or observation samples."}

def main():
    sources=json.loads(Path("weather_sources/summary.json").read_text())
    verification=json.loads(Path("weather_verification.json").read_text())
    imagery=json.loads(Path("weather_imagery/manifest.json").read_text())
    report=summarize(sources,verification,imagery)
    Path("weather_quality.json").write_text(json.dumps(report,indent=2))
    print(json.dumps({"cities":len(report["coverage"]),"score_groups":len(report["scores"]),"forecast_rows":report["forecast_rows"],"observation_rows":report["observation_rows"]}))
if __name__=="__main__": main()
