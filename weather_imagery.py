"""Collect official imagery snapshots; no automated storm interpretation."""
import json
from datetime import datetime,timezone
from pathlib import Path
from urllib.request import urlopen,Request
SOURCES={"radar_conus":"https://radar.weather.gov/ridge/standard/CONUS_0.gif","goes_east_geocolor":"https://cdn.star.nesdis.noaa.gov/GOES19/ABI/CONUS/GEOCOLOR/1250x750.jpg"}
def main():
    out=Path("weather_imagery");out.mkdir(exist_ok=True)
    report={}
    for name,url in SOURCES.items():
        try:
            with urlopen(Request(url,headers={"User-Agent":"WeatherResearch/1.0"}),timeout=60) as r:
                data=r.read(20_000_001)
                if len(data)>20_000_000 or not (data.startswith(b"GIF8") or data.startswith(bytes([255,216,255]))):
                    raise ValueError("Invalid or oversized imagery")
                suffix=".gif" if data.startswith(b"GIF8") else ".jpg"
                (out/(name+suffix)).write_bytes(data)
                report[name]={"url":url,"retrieved_at":datetime.now(timezone.utc).isoformat(),"last_modified":r.headers.get("Last-Modified"),"bytes":len(data)}
        except Exception as e: report[name]={"url":url,"error":str(e)}
    (out/"manifest.json").write_text(json.dumps(report,indent=2))
    print(report)
if __name__=="__main__": main()
