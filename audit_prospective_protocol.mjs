// Read-only prospective protocol audit. No fills are created or modified.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
function auditProspective(l, modelSha){
 const b=l.bankrollResearch, issues=[],warnings=[], names=['directional','moderate','conservative'], thresholds={directional:null,moderate:.01,conservative:.03};
 const check=(v,s)=>{if(!v)issues.push(s)};
 const fee=c=>Math.ceil(7*c*(100-c)/10000), cents=p=>Math.ceil(100*p-1e-9), near=(a,b)=>Math.abs(a-b)<1e-10;
 check(l.paperOnly===true&&b.paperOnly===true&&b.modelSha===modelSha,'paper-only and model pin');
 check(b.startingCents===2000&&b.quantity===1&&names.every(n=>b.thresholds[n]===thresholds[n]),'fixed protocol');
 const ws=Object.entries(b.windows).sort((a,b)=>a[1].signal-b[1].signal), at=b.summary.asOf;
 const first=Math.ceil((b.startedAt+600)/900)*900-600, missing=[], due=[];
 for(let s=first;s+240<=at;s+=900){due.push(s);if(!ws.some(([,w])=>w.signal===s))missing.push(s)}
 check(new Set(ws.map(([,w])=>w.signal)).size===ws.length,'unique signals');
 const events=Object.fromEntries(names.map(n=>[n,[]])), totals=Object.fromEntries(names.map(n=>[n,{fills:0,wins:0,losses:0,fees:0,payout:0}]));
 let same=0,modelOnly=0,marketOnly=0,bothWrong=0,modelLoss=0,marketLoss=0;
 for(const [t,w] of ws){
  const o=l.observations[t],q=w.execution, sq=w.signalQuote;
  check(t.startsWith('KXBTC15M-')&&w.signal>=b.startedAt&&w.close===w.signal+600&&w.predictionObservedAt>=w.signal&&w.predictionObservedAt<=w.signal+240&&w.predictionObservedAt<=at,t+' timing');
  check(o&&o.p===w.p&&o.marketProbability===w.marketProbability&&o.observedAt===w.predictionObservedAt,t+' source prediction');
  check(sq?.signalEnd===w.signal&&sq.previousEnd<w.signal,t+' candle chronology');
  if(w.outcome){check(['yes','no'].includes(w.outcome)&&o?.predictionOutcome===w.outcome&&w.settledAt>=w.close&&w.settledAt<=at,t+' source settlement');const y=Number(w.outcome==='yes'),m=Number(w.p>=.5)===y,k=Number(w.marketProbability>=.5)===y; if(m&&k)same++;else if(m)modelOnly++;else if(k)marketOnly++;else bothWrong++;modelLoss+=(w.p-y)**2;marketLoss+=(w.marketProbability-y)**2}
  const good=q?.status==='ok'&&Number.isSafeInteger(q.quoteAt)&&Number.isSafeInteger(q.bookAt)&&q.quoteAt>=w.predictionObservedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&q.bookAt<=w.signal+240&&q.bookAt<=at;
  if(good){if(!q.rawAsks)warnings.push(t+' raw asks absent');else for(const side of ['yes','no'])check(cents(q.rawAsks[side])===q.asks[side],t+' raw ask conversion '+side)}
  for(const n of names){
   const e=w.entries[n];if(!e){issues.push(t+' missing '+n);continue}
   const tag=t+' '+n;
   const chosen=n==='directional'?{side:w.p>=.5?'yes':'no',limit:null,edge:null}:['yes','no'].map(side=>{const limit=cents(side==='yes'?sq.signalYesAsk:1-sq.signalYesBid)+1;return {side,limit,edge:(side==='yes'?w.p:1-w.p)-(limit+fee(limit))/100}}).filter(x=>x.limit>0&&x.limit<100&&x.edge+1e-12>=thresholds[n]).sort((a,b)=>b.edge-a.edge)[0];
   if(!chosen){check(e.state==='no_signal',tag+' incorrect signal decision');continue}
   check(e.side===chosen.side&&e.limitCents===chosen.limit&&(chosen.edge===null?e.signalEdge===null:near(e.signalEdge,chosen.edge)),tag+' signal side/limit/edge');
   const ask=q?.asks?.[chosen.side],cost=ask+1,depth=q?.depth?.[chosen.side];
   const reject=!good?'missing_or_stale_live_quote':!Number.isInteger(ask)||ask<=0||cost>=100?'invalid_ask':chosen.limit!==null&&cost>chosen.limit?'price_above_limit':!Number.isFinite(depth)||depth<1?'insufficient_depth':null;
   if(reject){check(e.state==='no_fill'&&e.reason===reject,tag+' incorrect quote rejection');continue}
   if(e.state==='no_fill'){check(e.reason==='insufficient_cash',tag+' unexpected rejection');events[n].push({at:q.bookAt,kind:'rejectedCash',amount:cost+fee(cost),tag});continue}
   check(['settled','pending'].includes(e.state)&&e.quantity===1&&e.entryAt===q.bookAt&&e.askCents===ask&&e.costCents===cost&&e.feeCents===fee(cost)&&e.visibleDepth===depth,tag+' fill evidence');
   const z=totals[n];z.fills++;z.fees+=e.feeCents;events[n].push({at:e.entryAt,kind:'entry',cash:-cost-e.feeCents,reserve:cost,tag});
   if(e.state==='settled'){const win=e.side===w.outcome,payout=win?100:0;check(!!w.outcome&&e.win===win&&e.payoutCents===payout&&e.netCents===payout-cost-e.feeCents&&e.settledAt===w.settledAt,tag+' settlement arithmetic');z.wins+=Number(win);z.losses+=Number(!win);z.payout+=payout;events[n].push({at:e.settledAt,kind:'settlement',cash:payout,reserve:-cost,tag})}
   else check(!w.outcome,tag+' pending despite settlement');
  }
 }
 const accounts={};
 for(const n of names){let cash=2000,reserved=0,peak=2000,dd=0;const z=totals[n],a=b.accounts[n];const ev=events[n].sort((a,b)=>a.at-b.at||(a.kind==='settlement'?-1:1));
  const ties=new Set(ev.map(e=>e.at)).size!==ev.length;if(ties)warnings.push(n+' same-second ordering ambiguous');
  for(const e of ev){if(e.kind==='rejectedCash'){if(!ties)check(cash<e.amount,e.tag+' cash rejection');continue}cash+=e.cash;reserved+=e.reserve;if(!ties)check(cash>=0&&reserved>=0,e.tag+' no borrowing');peak=Math.max(peak,cash+reserved);dd=Math.max(dd,peak-cash-reserved)}
  check(a.cashCents===cash&&a.reservedCents===reserved&&a.equityCents===cash+reserved&&a.feesCents===z.fees&&a.payoutCents===z.payout&&a.wins===z.wins&&a.losses===z.losses&&a.fills===z.fills,n+' reconciliation');
  if(!ties)check(a.peakCents===peak&&a.drawdownCents===dd,n+' drawdown');
  accounts[n]={...z,cash,reserved,equity:cash+reserved,pnl:cash+reserved-2000,drawdown:dd}
 }
 const settled=same+modelOnly+marketOnly+bothWrong,score={settled,bothCorrect:same,modelOnly,marketOnly,bothWrong,modelCorrect:same+modelOnly,marketCorrect:same+marketOnly,modelBrier:settled?modelLoss/settled:null,marketBrier:settled?marketLoss/settled:null};
 const expected=b.summary.commonPredictionScore;
 check(expected.settled===settled&&expected.modelCorrect===score.modelCorrect&&expected.marketCorrect===score.marketCorrect&&(!settled||(near(expected.modelBrier,score.modelBrier)&&near(expected.marketBrier,score.marketBrier))),'paired prediction summary');
 check(b.summary.elapsedEligibleWindows===due.length&&b.summary.missed===missing.length,'coverage summary');
 return {issues,warnings,accounts,score,coverage:{due:due.length,evaluated:ws.length,evaluatedDue:due.length-missing.length,missing,quoteWindows:ws.filter(([,w])=>w.execution?.status==='ok').length}};
}
export {auditProspective};
if(process.argv[1]?.endsWith('audit_prospective_protocol.mjs')){
const l=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));
const m=readFileSync('contract_spot_research_2026-12-01.json');
const sha=createHash('sha1').update('blob '+m.length+'\0').update(m).digest('hex');
const r=auditProspective(l,sha);console.log(JSON.stringify(r,null,2));if(r.issues.length)process.exitCode=1;
}
