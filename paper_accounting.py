"""Evaluate an existing simulated settlement ledger. Never places orders."""
import argparse
import csv
import json
from decimal import Decimal
from datetime import date

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("ledger")
    parser.add_argument("--start",required=True,type=date.fromisoformat)
    parser.add_argument("--end",required=True,type=date.fromisoformat)
    args=parser.parse_args()
    days=(args.end-args.start).days
    if days<=0:
        parser.error("End must follow start; end is exclusive")
    with open("operating_costs.json") as f:
        monthly=Decimal(str(json.load(f)["total"]))
    gross=fees=Decimal(0)
    seen=set()
    with open(args.ledger,newline="") as f:
        for row in csv.DictReader(f):
            identifier=row["simulation_id"]
            if not identifier or identifier in seen:
                raise ValueError("Missing or duplicate simulation ID")
            seen.add(identifier)
            settled=date.fromisoformat(row["settlement_date"])
            if not args.start<=settled<args.end:
                raise ValueError("Settlement outside evaluation window")
            cost=Decimal(row["entry_cost_usd"])
            payout=Decimal(row["settlement_payout_usd"])
            fee=Decimal(row["fees_usd"])
            if any(not v.is_finite() or v<0 for v in (cost,payout,fee)):
                raise ValueError("Invalid ledger amounts")
            gross+=payout-cost
            fees+=fee
    overhead=monthly*12*Decimal(days)/Decimal("365.2425")
    result={"simulated_entries":len(seen),"calendar_days":days,
            "gross_usd":str(gross),"fees_usd":str(fees),
            "operating_cost_usd":str(overhead.quantize(Decimal(".01"))),
            "net_usd":str((gross-fees-overhead).quantize(Decimal(".01"))),
            "profitability_verified":False,
            "limitations":"Accounting only. Input provenance, executable quotes, settlement accuracy and simulation validity are not verified."}
    print(json.dumps(result,indent=2))

if __name__=="__main__":
    main()
