"""Track offline forecast research; never authorize trading."""
import json
from pathlib import Path

def main():
    report=json.loads(Path("research_report.json").read_text())
    path=Path("research_history.json")
    history=json.loads(path.read_text()) if path.exists() else []
    key=(report["holdout_start"],report["holdout_end"])
    previous=[r for r in history if r["holdout_end"]<key[0]]
    report["beats_baseline"]=report["holdout_brier"]<report["baseline_brier"]
    report["independent_prior_windows"]=len(previous)
    report["profitability_verified"]=False
    report["deployment_allowed"]=False
    report["baseline_skill"]=1-report["holdout_brier"]/report["baseline_brier"] if report["baseline_brier"]>0 else None
    history=[r for r in history if (r["holdout_start"],r["holdout_end"])!=key]
    history.append(report)
    history.sort(key=lambda r:r["holdout_end"])
    path.write_text(json.dumps(history[-400:],indent=2)+"\n")
    print(json.dumps(report,indent=2))

if __name__=="__main__":
    main()
