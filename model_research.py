"""Offline research only. No trading or order execution."""
import argparse
import time
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.model_selection import TimeSeriesSplit, GridSearchCV
from sklearn.metrics import accuracy_score, balanced_accuracy_score, brier_score_loss

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--full",action="store_true",help="Run exhaustive model search")
    args=parser.parse_args()
    started=time.perf_counter()
    d=pd.read_csv("history.csv").sort_values("timestamp")
    if d.timestamp.duplicated().any() or (d.timestamp % 900 != 0).any():
        raise ValueError("Invalid timestamps")
    d=d.set_index("timestamp").reindex(range(int(d.timestamp.min()),int(d.timestamp.max())+900,900)).rename_axis("timestamp").reset_index()
    p=d.close
    r=np.log(p).diff()
    x=pd.DataFrame(index=d.index)
    for k in (1,2,4,8,16,32,96):
        x[f"return_{k}"]=np.log(p/p.shift(k))
        x[f"vol_{k}"]=r.rolling(max(2,k)).std()
    x["hour_sin"]=np.sin(2*np.pi*(d.timestamp%86400)/86400)
    x["hour_cos"]=np.cos(2*np.pi*(d.timestamp%86400)/86400)
    y=(p.shift(-1)>p).astype(int)
    valid=p.rolling(97).count().eq(97)&x.notna().all(axis=1)&p.shift(-1).notna()&(p.shift(-1)!=p)
    x,y=x.loc[valid],y.loc[valid]
    cut=int(len(x)*.7)
    xt,yt=x.iloc[:cut-1],y.iloc[:cut-1]
    xv,yv=x.iloc[cut:],y.iloc[cut:]
    candidates=[
        (make_pipeline(StandardScaler(),LogisticRegression(max_iter=500)),{"logisticregression__C":[.01,.1,1,10]}),
        (HistGradientBoostingClassifier(random_state=42,early_stopping=False),{"max_leaf_nodes":[7,15,31],"learning_rate":[.03,.1],"max_iter":[50,100]})
    ]
    if not args.full:
        candidates[0][1]["logisticregression__C"]=[.1,1]
        candidates[1][1].update({"max_leaf_nodes":[7,15],"learning_rate":[.1],"max_iter":[50]})
    searches=[]
    for model,grid in candidates:
        s=GridSearchCV(model,grid,cv=TimeSeriesSplit(n_splits=5 if args.full else 3,gap=1),scoring="neg_brier_score",n_jobs=2)
        s.fit(xt,yt)
        searches.append(s)
        print(type(model).__name__,s.best_params_,"CV Brier",-s.best_score_)
    best=max(searches,key=lambda s:s.best_score_)
    prob=best.predict_proba(xv)[:,1]
    pred=(prob>=.5).astype(int)
    print("Selected:",best.best_params_)
    print("Holdout samples:",len(yv))
    print("Accuracy:",accuracy_score(yv,pred))
    print("Balanced accuracy:",balanced_accuracy_score(yv,pred))
    print("Brier:",brier_score_loss(yv,prob))
    print("Constant accuracy benchmark:",max(yv.mean(),1-yv.mean()))
    print("Training prevalence Brier:",brier_score_loss(yv,np.full(len(yv),yt.mean())))
    print("Elapsed seconds:",round(time.perf_counter()-started,3))
    print("Research only: rolling holdouts overlap across runs; no independent profitability claim.")

if __name__=="__main__":
    main()
