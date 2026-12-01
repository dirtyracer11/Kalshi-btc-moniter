"""Meteorological verification against NWS station observations."""
import json, sqlite3, statistics, math
from pathlib import Path
from datetime import datetime, timezone
from collections import defaultdict

HORIZONS=(1,3,6,12,24,48,72,168)
VARIABLES={"temperature_2m":"temperature","wind_speed_10m":"windSpeed","wind_gusts_10m":"windGust"}
def stamp(s):
    d=datetime.fromisoformat(s.replace("Z","+00:00"))
    return int((d if d.tzinfo else d.replace(tzinfo=timezone.utc)).timestamp())
def finite(v):
    return isinstance(v,(int,float)) and math.isfinite(v)
def main():
    db=sqlite3.connect("weather_archive.sqlite")
    db.executescript("""CREATE TABLE IF NOT EXISTS forecasts(city TEXT,model TEXT,issued INTEGER,valid INTEGER,variable TEXT,value REAL,spread REAL,PRIMARY KEY(city,model,issued,valid,variable));
    CREATE TABLE IF NOT EXISTS observations(city TEXT,station TEXT,valid INTEGER,variable TEXT,value REAL,PRIMARY KEY(city,station,valid,variable));""")
    root=Path("weather_sources")
    for p in root.glob("*.json"):
        if p.name=="summary.json": continue
        obj=json.loads(p.read_text()); data=obj["data"]; issued=stamp(obj["retrieved_at"])
        city,model=p.stem.split("_",1)
        if model.startswith("station_"):
            for f in data.get("features",[]):
                q=f["properties"]; t=stamp(q["timestamp"])
                for var,key in VARIABLES.items():
                    v=q.get(key,{}) or {}; value=v.get("value")
                    expected="wmoUnit:degC" if var=="temperature_2m" else "wmoUnit:km_h-1"
                    if finite(value) and v.get("unitCode")==expected:
                        db.execute("INSERT OR IGNORE INTO observations VALUES(?,?,?,?,?)",(city,model,t,var,value))
        elif "hourly" in data:
            h=data["hourly"]
            for i,s in enumerate(h["time"]):
                t=stamp(s)
                if t<=issued: continue
                for var in VARIABLES:
                    members=[a[i] for k,a in h.items() if (k==var or k.startswith(var+"_member")) and finite(a[i])]
                    if members:
                        db.execute("INSERT OR IGNORE INTO forecasts VALUES(?,?,?,?,?,?,?)",(city,model,issued,t,var,statistics.mean(members),statistics.pstdev(members) if len(members)>1 else None))
    db.commit()
    groups=defaultdict(list)
    for city,model,issued,valid,var,value,spread in db.execute("SELECT * FROM forecasts ORDER BY issued,valid"):
        lead=(valid-issued)/3600
        horizon=min(HORIZONS,key=lambda h:abs(h-lead))
        if abs(horizon-lead)>1: continue
        obs=db.execute("SELECT value,valid FROM observations WHERE city=? AND variable=? AND ABS(valid-?)<=1800 ORDER BY ABS(valid-?),station LIMIT 1",(city,var,valid,valid)).fetchone()
        if obs: groups[(city,model,var,horizon)].append((issued,obs[1],value-obs[0],spread))
    report={}
    for key,rows in groups.items():
        raw=[]; corrected=[]; spreads=[]
        for issued,valid,error,spread in rows:
            past=[e for _,t,e,_ in rows if t<issued]
            raw.append(abs(error))
            if len(past)>=20: corrected.append((abs(error),abs(error-statistics.mean(past))))
            if spread is not None: spreads.append(spread)
        report["|".join(map(str,key))]={"n":len(raw),"mae":statistics.mean(raw),"bias":statistics.mean(r[2] for r in rows),"paired_n":len(corrected),"paired_raw_mae":statistics.mean(x[0] for x in corrected) if corrected else None,"corrected_mae":statistics.mean(x[1] for x in corrected) if corrected else None,"mean_ensemble_spread":statistics.mean(spreads) if spreads else None}
    Path("weather_verification.json").write_text(json.dumps({"scores":report,"forecast_rows":db.execute("SELECT count(*) FROM forecasts").fetchone()[0],"observation_rows":db.execute("SELECT count(*) FROM observations").fetchone()[0],"limitations":"Station proximity and observation availability need validation; retrieval time approximates forecast issue time. Bias correction is evaluated retrospectively, not deployed."},indent=2))
    db.close()
if __name__=="__main__": main()
