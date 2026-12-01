"""Archive official weather observations, alerts and model ensembles for meteorological research."""
import json
from datetime import datetime,timezone
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.parse import urlencode
from weather_research import CITIES

LOCATIONS={**CITIES,"Seattle":(47.45,-122.31),"Boston":(42.36,-71.01),"Dallas":(32.90,-97.04),"Phoenix":(33.43,-112.01),"Atlanta":(33.64,-84.43),"Los Angeles":(33.94,-118.41)}
def fetch(url):
    with urlopen(Request(url,headers={"User-Agent":"WeatherResearch/1.0 (public meteorological research)","Accept":"application/geo+json, application/json"}),timeout=45) as r:
        return json.load(r)
def main():
    now=datetime.now(timezone.utc)
    out=Path("weather_sources");out.mkdir(exist_ok=True)
    summary={}
    for city,(lat,lon) in LOCATIONS.items():
        results={}
        errors={}
        def save(name,fn):
            try:
                data=fn()
                (out/f"{city}_{name}.json").write_text(json.dumps({"retrieved_at":now.isoformat(),"data":data}))
                results[name]=True
                return data
            except Exception as e:
                errors[name]=str(e)
                return {}
        point=save("nws_point",lambda:fetch(f"https://api.weather.gov/points/{lat},{lon}")).get("properties",{})
        for name,key in [("nws_hourly","forecastHourly"),("nws_daily","forecast"),("nws_grid","forecastGridData")]:
            if point.get(key):
                save(name,lambda key=key:fetch(point[key]))
        if point.get("observationStations"):
            stations=save("stations",lambda:fetch(point["observationStations"])).get("features",[])
            for station in stations[:2]:
                url=station.get("id")
                if url: save("station_"+url.rsplit("/",1)[-1],lambda url=url:fetch(url+"/observations?limit=48"))
        save("alerts",lambda:fetch(f"https://api.weather.gov/alerts/active?point={lat},{lon}"))
        for model in ("gfs_seamless","ecmwf_ifs025","icon_seamless"):
            params=dict(latitude=lat,longitude=lon,hourly="temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m",models=model,forecast_days=7,timezone="GMT")
            save(model,lambda params=params:fetch("https://api.open-meteo.com/v1/forecast?"+urlencode(params)))
        params=dict(latitude=lat,longitude=lon,hourly="temperature_2m,precipitation,wind_speed_10m",models="gfs_seamless",forecast_days=7,timezone="GMT")
        save("ensemble",lambda:fetch("https://ensemble-api.open-meteo.com/v1/ensemble?"+urlencode(params)))
        summary[city]={"retrieved":list(results),"errors":errors}
        print(city,json.dumps(summary[city]),flush=True)
    (out/"summary.json").write_text(json.dumps(summary,indent=2))
    if not any("nws_hourly" in v["retrieved"] for v in summary.values()):
        raise RuntimeError("No official hourly forecasts retrieved")
if __name__=="__main__":
    main()
