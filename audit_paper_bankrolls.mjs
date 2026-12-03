import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
function audit(ledger, modelSha) {
 const b=ledger.bankrollResearch, issues=[], warnings=[], names=['directional','moderate','conservative'];
 const check=(v,s)=>{if(!v)issues.push(s)};
 check(ledger.paperOnly===true&&b?.paperOnly===true,'paper-only flags');
 if(!b)return {issues,warnings};
 check(b.modelSha===modelSha,'model pin');check(b.startingCents===2000&&b.quantity===1,'fixed starting capital and quantity');
 check(b.thresholds.directional===null&&b.thresholds.moderate===.01&&b.thresholds.conservative===.03,'fixed thresholds');
 const windows=Object.entries(b.windows), counts={}, missing=[];
 const at=b.summary.asOf, first=Math.ceil((b.startedAt+600)/900)*900-600;
 for(let s=first;s+240<=at;s+=900)if(!windows.some(([,w])=>w.signal===s))missing.push(s);
 check(new Set(windows.map(([,w])=>w.signal)).size===windows.length,'duplicate signal windows');
 for(const [ticker,w] of windows){
  check(ticker.startsWith('KXBTC15M-')&&w.signal>=b.startedAt&&w.close===w.signal+600&&w.predictionObservedAt>=w.signal&&w.predictionObservedAt<=w.signal+240,ticker+' chronology');
  const old=ledger.observations[ticker];check(!!old&&old.p===w.p,ticker+' original prediction');
  if(w.outcome)check(old?.predictionOutcome===w.outcome&&w.settledAt>=w.close,ticker+' settlement source');
  if(w.execution?.status==='ok'&&!w.execution.rawAsks)warnings.push(ticker+' raw decimal ask absent; rounded asks retained');
 }
 for(const n of names){
  const a=b.accounts[n];let fees=0,payout=0,spent=0,reserved=0,wins=0,losses=0,fills=0;const events=[];
  for(const [ticker,w] of windows){
   const e=w.entries[n];if(!e){issues.push(ticker+' missing '+n);continue;}
   if(!['settled','pending'].includes(e.state))continue;
   fills++;const q=w.execution, label=ticker+' '+n;
   check(q?.status==='ok'&&e.quantity===1&&q.asks[e.side]===e.askCents&&e.costCents===e.askCents+1&&q.depth[e.side]>=1,label+' quote/depth');
   check(q.quoteAt>=w.predictionObservedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&e.entryAt===q.bookAt&&e.entryAt<=w.signal+240,label+' entry chronology');
   check(e.costCents>0&&e.costCents<100&&e.feeCents===Math.ceil(7*e.costCents*(100-e.costCents)/10000),label+' fee');
   if(n==='directional')check(e.side===(w.p>=.5?'yes':'no'),label+' direction');
   else check(e.costCents<=e.limitCents&&e.signalEdge+1e-12>=b.thresholds[n],label+' edge');
   fees+=e.feeCents;spent+=e.costCents;events.push({at:e.entryAt,cash:-e.costCents-e.feeCents,reserve:e.costCents});
   if(e.state==='pending'){reserved+=e.costCents;check(!w.outcome,label+' pending after outcome');}
   else {const win=e.side===w.outcome;check(e.win===win&&e.payoutCents===(win?100:0)&&e.netCents===e.payoutCents-e.costCents-e.feeCents&&e.settledAt===w.settledAt,label+' payout');wins+=Number(win);losses+=Number(!win);payout+=e.payoutCents;events.push({at:e.settledAt,cash:e.payoutCents,reserve:-e.costCents});}
  }
  const cash=2000-spent-fees+payout,equity=cash+reserved;
  check(a.cashCents===cash&&a.reservedCents===reserved&&a.equityCents===equity&&a.feesCents===fees&&a.payoutCents===payout&&a.wins===wins&&a.losses===losses&&a.fills===fills,n+' totals');
  let c=2000,v=0,peak=2000,dd=0;events.sort((x,y)=>x.at-y.at||y.cash-x.cash);
  for(const e of events){c+=e.cash;v+=e.reserve;check(c>=0&&v>=0,n+' no borrowing');peak=Math.max(peak,c+v);dd=Math.max(dd,peak-c-v);}
  if(new Set(events.map(e=>e.at)).size===events.length)check(a.peakCents===peak&&a.drawdownCents===dd,n+' drawdown');else warnings.push(n+' tied timestamps; drawdown order not independently verified');
  counts[n]={cash,reserved,equity,fees,payout,wins,losses,fills,drawdown:a.drawdownCents};
 }
 return {issues,warnings,counts,missingEligibleSignals:missing,windows:windows.length};
}
const ledger=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));
const model=readFileSync('contract_spot_research_2026-12-01.json');
const sha=createHash('sha1').update('blob '+model.length+'\0').update(model).digest('hex');
const result=audit(ledger,sha);
console.log(JSON.stringify(result,null,2));
if(result.issues.length)process.exitCode=1;
export {audit};
