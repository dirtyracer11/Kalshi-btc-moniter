"""Research-only BTC direction backtest. No orders or credentials."""
import argparse
import csv
import math
from datetime import datetime, timezone

def evaluate(rows):
    # Each row is a completed 15-minute candle, timestamp in Unix seconds.
    rows = sorted(rows)
    if len(rows) < 200:
        raise ValueError("Need at least 200 candles")
    if any(not math.isfinite(p) or p <= 0 for _, p in rows):
        raise ValueError("Invalid close")
    if any(b[0]-a[0] <= 0 or (b[0]-a[0]) % 900 != 0 for a,b in zip(rows,rows[1:])):
        raise ValueError("Invalid or duplicate candle timestamps")
    prices = [p for _,p in rows]
    split = int(len(rows)*0.7)
    def score(start, end, rule):
        hits = n = 0
        for i in range(max(12,start),end-1):
            if rows[i+1][0]-rows[i-12][0] != 13*900:
                continue
            actual = (prices[i+1]>prices[i])-(prices[i+1]<prices[i])
            if actual == 0:
                continue
            pred = rule(i)
            hits += pred == actual
            n += 1
        return hits,n
    rules = {"always_up":lambda i:1,"always_down":lambda i:-1}
    for k in (1,2,4,8,12):
        for sign in (1,-1):
            rules[f"{'momentum' if sign==1 else 'reversal'}_{k}"] = (
                lambda i,k=k,sign=sign: sign*(1 if prices[i]>=prices[i-k] else -1))
    train = {name:score(12,split,rule) for name,rule in rules.items()}
    best = max(train,key=lambda name:train[name][0]/max(1,train[name][1]))
    print("Selected using training data only:",best)
    print("Training comparison:")
    for name,(h,n) in sorted(train.items(),key=lambda item:item[1][0]/max(1,item[1][1]),reverse=True):
        print(f"Training {name}: {h}/{n} = {h/max(n,1):.2%}")
    for name in dict.fromkeys([best,"always_up","always_down"]):
        h,n=score(split,len(rows),rules[name])
        print(f"Holdout {name}: {h}/{n} = {h/max(n,1):.2%}")
    h,n=score(split,len(rows),rules[best])
    baseline=max(score(split,len(rows),rules[name])[0] for name in ("always_up","always_down"))
    print(f"Holdout advantage over strongest constant baseline: {(h-baseline)/max(n,1):+.2%}")
    print("Price direction only; not Kalshi settlement or net profitability.")

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("csv",help="CSV with timestamp (Unix seconds), close")
    args=parser.parse_args()
    with open(args.csv,newline="") as f:
        evaluate([(int(r["timestamp"]),float(r["close"])) for r in csv.DictReader(f)])

if __name__=="__main__":
    main()
