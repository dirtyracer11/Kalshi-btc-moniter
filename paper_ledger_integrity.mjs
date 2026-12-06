// Reconcile prior and current paper decisions without altering any entries.
export function verifyPaperBalances(groups){
 if(!Array.isArray(groups)||!groups.length)throw Error('Missing paper account groups');
 let accounts=0,settled=0,pending=0;
 for(const {key,bank} of groups){
  const fail=reason=>{throw Error('Paper ledger integrity: '+key+' '+reason);};
  if(bank?.paperOnly!==true||!Number.isSafeInteger(bank.startingCents)||bank.startingCents<=0)fail('invalid paper bank');
  const names=['directional','moderate','conservative'];
  if(Object.keys(bank.accounts??{}).sort().join()!==[...names].sort().join()||!bank.windows)fail('invalid accounts or windows');
  const cents=n=>Number.isSafeInteger(n)&&n>=0;
  for(const name of names){
   const a=bank.accounts[name];
   let cash=bank.startingCents,reserve=0,fees=0,payout=0,wins=0,losses=0,fills=0,contracts=0;
   for(const [ticker,w] of Object.entries(bank.windows)){
    const e=w.entries?.[name],check=(yes,field)=>{if(!yes)fail(name+' '+ticker+' '+field);};
    check(['no_signal','no_fill','pending','settled'].includes(e?.state),'invalid decision state');
    if(!['pending','settled'].includes(e.state))continue;
    const n=e.quantity,principal=e.principalCents??e.costCents;
    check(cents(principal)&&principal>0&&cents(e.feeCents)&&Number.isSafeInteger(n)&&n>0,'invalid fill amounts');
    check(['yes','no'].includes(e.side)&&Number.isSafeInteger(e.entryAt)&&e.entryAt>=w.signal&&e.entryAt<=w.signal+240&&e.entryAt<w.close,'invalid entry time or side');
    cash-=principal+e.feeCents;fees+=e.feeCents;fills++;contracts+=n;
    if(e.state==='pending'){check(!w.outcome,'pending after settlement');reserve+=principal;pending++;continue;}
    check(['yes','no'].includes(w.outcome)&&e.settledAt===w.settledAt&&e.settledAt>=w.close,'invalid settlement');
    const won=e.side===w.outcome,paid=won?100*n:0;
    check(e.win===won&&e.payoutCents===paid&&e.netCents===paid-principal-e.feeCents,'inconsistent payout');
    payout+=paid;cash+=paid;wins+=Number(won);losses+=Number(!won);settled++;
   }
   const expected={cashCents:cash,reservedCents:reserve,feesCents:fees,payoutCents:payout,
    equityCents:cash+reserve,fills,wins,losses};
   // Sized banks persist total purchased contracts, including pending positions.
   if(bank.riskBps!==undefined||Object.hasOwn(a,'contracts'))expected.contracts=contracts;
   for(const [field,value] of Object.entries(expected))if(!cents(value)||a[field]!==value)fail(name+' '+field+' does not reconcile');
   accounts++;
  }
 }
 return {accounts,settled,pending};
}
