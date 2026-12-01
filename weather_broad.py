"""General meteorological research; no market integration."""
import json
from datetime import datetime,timezone,timedelta
from urllib.request import urlopen
from urllib.parse import urlencode
from pathlib import Path
import numpy as np
import pandas as pd
from weather_research import CITIES

CORE="temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,snowfall,pressure_msl,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m".split(",")
EXTRA="apparent_temperature,precipitation_probability,rain,visibility,cape,shortwave_radiation,snow_depth,wind_speed_80m,wind_direction_80m".split(",")
def request(host,path,params):
    with urlopen("https://"+host+path+"?"+urlencode(params),timeout=90) as r:
        return json.load(r)
def frame(data):
    f=pd.DataFrame(data["hourly"])
    return f.set_index(pd.to_datetime(f.pop("time"),utc=True))
def main():
    now=datetime.now(timezone.utc)
    end=now.date()-timedelta(days=14)
    start=end-timedelta(days=180)
    out=Path("weather_broad");out.mkdir(exist_ok=True)
    report={}
    for city,(lat,lon) in CITIES.items():
        common=dict(latitude=lat,longitude=lon,timezone="GMT",temperature_unit="fahrenheit",wind_speed_unit="mph",precipitation_unit="inch")
        live=request("api.open-meteo.com","/v1/forecast",dict(common,hourly=",".join(CORE+EXTRA),current=",".join(CORE),forecast_days=7))
        (out/(city+"_live.json")).write_text(json.dumps({"retrieved_at":now.isoformat(),"data":live}))
        historical=request("archive-api.open-meteo.com","/v1/archive",dict(common,hourly=",".join(CORE),start_date=str(start),end_date=str(end)))
        (out/(city+"_history.json")).write_text(json.dumps(historical))
        actual=frame(historical)
        scores={}
        errors=[]
        for lead in (1,3,7):
            try:
                keys=[v+"_previous_day"+str(lead) for v in CORE]
                archived=request("previous-runs-api.open-meteo.com","/v1/forecast",dict(common,hourly=",".join(keys),start_date=str(start),end_date=str(end),models="gfs_seamless"))
                (out/(city+"_lead"+str(lead)+".json")).write_text(json.dumps(archived))
                forecasts=frame(archived)
                for v,k in zip(CORE,keys):
                    if k not in forecasts or v not in actual:
                        continue
                    joined=pd.concat([actual[v],forecasts[k]],axis=1).dropna()
                    if joined.empty: continue
                    diff=joined.iloc[:,1]-joined.iloc[:,0]
                    if v=="wind_direction_10m": diff=(diff+180)%360-180
                    scores[v+":"+str(lead)]={"n":len(diff),"mae":float(np.abs(diff).mean()),"bias":float(diff.mean())}
            except Exception as e:
                errors.append({"lead":lead,"error":str(e)})
        report[city]={"scores":scores,"errors":errors,"historical_hours":len(actual),"forecast_hours":len(live["hourly"]["time"])}
        print(city,json.dumps(report[city]),flush=True)
    (out/"summary.json").write_text(json.dumps({"cities":report,"limitations":"Current values are model-derived; historical reference is reanalysis, not station truth. Archived lead coverage varies. No safety-critical forecast use."},indent=2))
    if not any(x["scores"] for x in report.values()):
        raise RuntimeError("No archived lead-time scores available")
if __name__=="__main__":
    main()
