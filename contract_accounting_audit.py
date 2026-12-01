"""Audit contract data readiness for accounting. No orders or simulated fills."""
import json
from pathlib import Path
from decimal import Decimal

def main():
    archive=json.loads(Path("contract_prices.json").read_text())
    costs=json.loads(Path("operating_costs.json").read_text())
    records=archive["records"]
    seen=set()
    settled=0
    observations=0
    for record in records:
        ticker=record["ticker"]
        if ticker in seen or ticker!=record["market"]["ticker"]:
            raise ValueError("Duplicate or mismatched contract")
        seen.add(ticker)
        if record["market"].get("result") in ("yes","no"):
            settled+=1
        observations+=len(record["candles"])
    report={"contracts":len(records),"settled_contracts":settled,
            "historical_observations":observations,
            "monthly_operating_cost_usd":str(Decimal(str(costs["total"]))),
            "verified_simulated_ledger_available":False,
            "net_profit_usd":None,
            "blockers":["No validated simulated transaction ledger","Historical candles do not establish executable fills or applicable fees"],
            "profitability_verified":False}
    Path("accounting_readiness.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2))
if __name__=="__main__":
    main()
