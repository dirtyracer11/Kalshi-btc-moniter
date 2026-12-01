"""Offline forecast research. No orders, trading credentials or profit claims."""
import json
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import brier_score_loss
from sklearn.model_selection import TimeSeriesSplit

def main():
    d = pd.read_csv("history.csv").sort_values("timestamp").reset_index(drop=True)
    if len(d)<3000 or d.timestamp.duplicated().any() or (d.timestamp % 900 != 0).any() or not np.isfinite(d.close).all() or (d.close<=0).any():
        raise ValueError("Invalid or insufficient candle history")
    d=d.set_index("timestamp").reindex(range(int(d.timestamp.min()),int(d.timestamp.max())+900,900)).rename_axis("timestamp").reset_index()
    p=d.close
    r=np.log(p).diff()
    x=pd.DataFrame({f"ret{k}":np.log(p/p.shift(k)) for k in (1,2,4,8,16,32,96)})
    for k in (4,16,96):
        x[f"vol{k}"]=r.rolling(k).std()
    y=(p.shift(-1)>p).astype(int)
    valid=p.rolling(97).count().eq(97)&x.notna().all(axis=1)&p.shift(-1).notna()
    x,y,t=x[valid].reset_index(drop=True),y[valid].reset_index(drop=True),d.timestamp[valid].reset_index(drop=True)
    cut=int(len(x)*.8)
    train=x.iloc[:cut-1]
    target=y.iloc[:cut-1]
    models={"logistic_"+str(c):make_pipeline(StandardScaler(),LogisticRegression(C=c,max_iter=500)) for c in (.01,.1,1)}
    models.update({f"boost_{n}":HistGradientBoostingClassifier(max_leaf_nodes=n,max_iter=100,early_stopping=False,random_state=42) for n in (7,15)})
    # Reproducible rotating research candidates, selected only on training folds.
    rng=np.random.default_rng(int(t.iloc[0]//86400 + t.iloc[-1]//86400))
    pool=[(n,r) for n in (5,9,13,21,31) for r in (.025,.05,.1)]
    for i,j in enumerate(rng.choice(len(pool),size=4,replace=False)):
        leaves,rate=pool[int(j)]
        models[f'explore_{i}_{leaves}_{rate}']=HistGradientBoostingClassifier(max_leaf_nodes=leaves,learning_rate=rate,max_iter=80,early_stopping=False,random_state=42)
    scores={}
    for name,model in models.items():
        losses=[]
        for a,b in TimeSeriesSplit(n_splits=5,gap=1).split(train):
            model.fit(train.iloc[a],target.iloc[a])
            losses.append(brier_score_loss(target.iloc[b],model.predict_proba(train.iloc[b])[:,1]))
        scores[name]=float(np.mean(losses))
    winner=min(scores,key=scores.get)
    model=models[winner].fit(train,target)
    actual=y.iloc[cut:]
    prob=model.predict_proba(x.iloc[cut:])[:,1]
    baseline=np.full(len(actual),target.mean())
    with open("operating_costs.json") as f:
        costs=json.load(f)
    report={"selected_model":winner,"validation_brier":scores,"holdout_brier":float(brier_score_loss(actual,prob)),"baseline_brier":float(brier_score_loss(actual,baseline)),"holdout_samples":len(actual),"holdout_start":int(t.iloc[cut]),"holdout_end":int(t.iloc[-1]),"monthly_cost_usd":costs["total"],"profitability":None,"limitations":"Coinbase direction proxy, not Kalshi settlement or executable quotes. Rolling holdouts overlap. No verified profitability."}
    with open("research_report.json","w") as f:
        json.dump(report,f,indent=2)
    print(json.dumps(report,indent=2))

if __name__=="__main__":
    main()
