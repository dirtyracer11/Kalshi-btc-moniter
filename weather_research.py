"""Daily temperature forecasting research, independent of financial markets."""
import json
import math
from datetime import date, timedelta
from urllib.request import urlopen
from urllib.parse import urlencode
from pathlib import Path
import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error
from sklearn.model_selection import TimeSeriesSplit

CITIES={"Indianapolis":(39.77,-86.16),"Chicago":(41.88,-87.63),"New York":(40.71,-74.01),"Miami":(25.76,-80.19),"Denver":(39.74,-104.99)}

def fetch(lat,lon):
    end=date.today()-timedelta(days=10)
    params=dict(latitude=lat,longitude=lon,start_date=str(end-timedelta(days=365*8)),end_date=str(end),daily="temperature_2m_max",temperature_unit="fahrenheit",timezone="auto")
    with urlopen("https://archive-api.open-meteo.com/v1/archive?"+urlencode(params),timeout=90) as r:
        data=json.load(r)["daily"]
    return pd.Series(data["temperature_2m_max"],index=pd.to_datetime(data["time"]),dtype=float).asfreq("D")

def features(s):
    x=pd.DataFrame(index=s.index)
    for lag in (1,2,3,7,14,365):
        x[f"lag{lag}"]=s.shift(lag)
    x["mean7"]=s.shift(1).rolling(7).mean()
    x["mean30"]=s.shift(1).rolling(30).mean()
    phase=2*np.pi*s.index.dayofyear/365.2425
    x["sin"]=np.sin(phase)
    x["cos"]=np.cos(phase)
    return x

def evaluate(s):
    x=features(s)
    valid=x.notna().all(axis=1)&s.notna()
    x,y=x[valid],s[valid]
    if len(y)<1000:
        raise ValueError("Insufficient observations")
    cut=int(len(y)*.8)
    train,target=x.iloc[:cut],y.iloc[:cut]
    test,actual=x.iloc[cut:],y.iloc[cut:]
    candidates={"ridge":Ridge(alpha=10),"boost_small":HistGradientBoostingRegressor(max_leaf_nodes=7,random_state=42),"boost_medium":HistGradientBoostingRegressor(max_leaf_nodes=15,random_state=42)}
    cv={}
    for name,m in candidates.items():
        cv[name]=float(np.mean([mean_absolute_error(target.iloc[b],m.fit(train.iloc[a],target.iloc[a]).predict(train.iloc[b])) for a,b in TimeSeriesSplit(n_splits=5).split(train)]))
    winner=min(cv,key=cv.get)
    model=candidates[winner].fit(train,target)
    pred=model.predict(test)
    errors=np.abs(actual.to_numpy()-pred)
    result={"selected_model":winner,"cv_mae_f":cv,"holdout_days":len(actual),"mae_f":float(errors.mean()),"rmse_f":float(np.sqrt(mean_squared_error(actual,pred))),"persistence_mae_f":float(mean_absolute_error(actual,test.lag1)),"seasonal_mae_f":float(mean_absolute_error(actual,test.lag365)),"within_3f":float(np.mean(errors<=3)),"holdout_start":str(actual.index[0].date()),"holdout_end":str(actual.index[-1].date())}
    # Archive latency means this is a retrospective one-day forecast, not today's forecast.
    extended=s.reindex(s.index.union(pd.DatetimeIndex([s.index[-1]+pd.Timedelta(days=1)])))
    next_x=features(extended).iloc[[-1]]
    if next_x.notna().all(axis=None):
        model.fit(x,y)
        result["archive_next_day_estimate_f"]=float(model.predict(next_x)[0])
        result["estimate_date"]=str(next_x.index[0].date())
    return result

def main():
    results={}
    for city,(lat,lon) in CITIES.items():
        results[city]=evaluate(fetch(lat,lon))
        print(city,json.dumps(results[city]),flush=True)
    Path("weather_report.json").write_text(json.dumps({"results":results,"limitations":"Gridded historical reanalysis, not station observations or archived operational forecasts. Rolling one-day evaluation assumes prior-day observations available. No live forecast or financial evaluation."},indent=2))
if __name__=="__main__":
    main()
