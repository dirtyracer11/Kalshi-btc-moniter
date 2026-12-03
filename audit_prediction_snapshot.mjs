import {readFileSync} from 'node:fs';
function auditSnapshot(j,previous){
 const issues=[],check=(condition,message)=>{if(!condition)issues.push(message)},valid=p=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1;
 const records=Object.entries(j.observations),at=j.lastScan.at,start=j.scanStats.historyStart;
 const ticker=close=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'2-digit',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(close*1000)).map(x=>[x.type,x.value]));return `KXBTC15M-${p.year}${p.month.toUpperCase()}${p.day}${p.hour}${p.minute}-${p.minute}`};
 const byClose=new Map(),expected=[],fields=['close','signal','observedAt','p','marketProbability','quoteEvidence'];
 check(j.paperOnly===true&&j.bankrollResearch.paperOnly===true,'paper-only flag missing');
 for(const [k,o] of records){
  check(Number.isSafeInteger(o.close)&&o.close%900===0&&o.signal===o.close-600&&o.observedAt>=o.signal&&o.observedAt<o.close&&o.observedAt<=at&&valid(o.p)&&valid(o.marketProbability),`invalid prediction ${k}`);
  if(Number.isSafeInteger(o.close)&&o.close%900===0)check(k===ticker(o.close),`ticker mismatch ${k}`);
  check(!byClose.has(o.close),`duplicate close ${k}`);byClose.set(o.close,[k,o]);
  if(o.predictionOutcome)check(['yes','no'].includes(o.predictionOutcome)&&o.predictionSettledAt>=o.close&&o.predictionSettledAt<=at,`invalid settlement ${k}`);
 }
 const old=Object.entries(previous?.observations??{});
 for(const [k,o] of old){const n=j.observations[k];check(!!n&&fields.every(f=>JSON.stringify(n[f])===JSON.stringify(o[f])),`prior prediction changed ${k}`);if(o.predictionOutcome)check(n?.predictionOutcome===o.predictionOutcome&&n?.predictionSettledAt===o.predictionSettledAt,`prior settlement changed ${k}`);}
 for(let close=Math.ceil((start+600)/900)*900;close-600<=at;close+=900){
  const k=ticker(close),o=j.observations[k];const good=o&&o.close===close&&o.signal===close-600&&o.observedAt>=o.signal&&o.observedAt<close&&o.observedAt<=at&&valid(o.p)&&valid(o.marketProbability);
  const state=good?(close<=at?'predicted_closed':'predicted_open'):close<=at?'missed':'open_not_predicted';
  expected.push({ticker:k,close,state,cause:state==='missed'?(j.decisions[k]?.state??'not_discovered_or_no_scan_record'):null,outcome:good?o.predictionOutcome??null:null});
 }
 const score=rows=>{let modelCorrect=0,marketCorrect=0,modelBrier=0,marketBrier=0,n=0;for(const w of rows){if(!['yes','no'].includes(w.outcome))continue;const o=j.observations[w.ticker],y=Number(w.outcome==='yes');n++;modelCorrect+=Number((o.p>=.5)===Boolean(y));marketCorrect+=Number((o.marketProbability>=.5)===Boolean(y));modelBrier+=(o.p-y)**2;marketBrier+=(o.marketProbability-y)**2;}return {settled:n,modelCorrect,marketCorrect,modelBrier:n?modelBrier/n:null,marketBrier:n?marketBrier/n:null}};
 const closed=expected.filter(w=>w.close<=at),predicted=expected.filter(w=>w.state.startsWith('predicted')),missed=closed.filter(w=>w.state==='missed'),bank=j.bankrollResearch,accounts={},book={windows:0,sideChecks:0},bankRows=[];
 for(const [k,w] of Object.entries(bank.windows)){
  const o=j.observations[k];check(!!o&&o.close===w.close&&o.p===w.p&&o.marketProbability===w.marketProbability&&o.observedAt===w.predictionObservedAt,`bank prediction mismatch ${k}`);
  if(w.outcome)check(w.outcome===o?.predictionOutcome&&w.settledAt===o?.predictionSettledAt,`bank outcome mismatch ${k}`);
  bankRows.push({ticker:k,outcome:w.outcome});
  const q=w.execution;if(q?.depthEvidence){book.windows++;for(const side of ['yes','no']){const opposite=side==='yes'?'no':'yes';const d=q.depthEvidence.bids[opposite],levels=d?.levels??[],mult=q.depthEvidence.bidMultiplier;const sum=levels.reduce((s,l)=>s+(Number.isFinite(Number(l[0]))&&Number.isFinite(Number(l[1]))&&100-Number(l[0])*mult<=q.asks[side]+1+1e-8?Math.max(0,Number(l[1])):0),0);book.sideChecks++;check(Math.abs(sum-q.depth[side])<1e-6,`depth mismatch ${k} ${side}`);}}
 }
 for(const [name,a] of Object.entries(bank.accounts)){
  let cost=0,fees=0,reserved=0,payout=0,wins=0,losses=0,fills=0;const events=[];
  for(const [k,w] of Object.entries(bank.windows)){const e=w.entries[name];if(!['pending','settled'].includes(e?.state))continue;fills++;cost+=e.costCents;fees+=e.feeCents;const q=w.execution;check(e.quantity===1&&e.costCents===q.asks[e.side]+1&&e.feeCents===Math.ceil(7*e.costCents*(100-e.costCents)/10000)&&e.entryAt===q.bookAt&&q.quoteAt>=w.predictionObservedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&e.entryAt<=w.signal+240&&e.visibleDepth>=1,`invalid entry ${name} ${k}`);events.push({at:e.entryAt,kind:1,delta:-e.costCents-e.feeCents,reserve:e.costCents});
   if(e.state==='pending')reserved+=e.costCents;else{const win=e.side===w.outcome,p=win?100:0;check(e.win===win&&e.payoutCents===p&&e.netCents===p-e.costCents-e.feeCents&&e.settledAt===w.settledAt,`invalid payout ${name} ${k}`);payout+=p;wins+=Number(win);losses+=Number(!win);events.push({at:e.settledAt,kind:0,delta:p,reserve:-e.costCents});}}
  const cash=bank.startingCents-cost-fees+payout,equity=cash+reserved;let c=bank.startingCents,res=0,peak=c,dd=0;for(const e of events.sort((a,b)=>a.at-b.at||a.kind-b.kind)){c+=e.delta;res+=e.reserve;peak=Math.max(peak,c+res);dd=Math.max(dd,peak-c-res);check(c>=0&&res>=0,`negative cash or reserve ${name}`);}
  for(const [k,v] of Object.entries({cashCents:cash,reservedCents:reserved,equityCents:equity,feesCents:fees,payoutCents:payout,wins,losses,fills,peakCents:peak,drawdownCents:dd}))check(a[k]===v,`account mismatch ${name} ${k}`);
  accounts[name]={cashCents:cash,reservedCents:reserved,equityCents:equity,feesCents:fees,payoutCents:payout,wins,losses,fills,pending:fills-wins-losses,netPnlCents:equity-bank.startingCents,drawdownCents:dd};
 }
 return {paperOnly:true,asOf:new Date(at*1000).toISOString(),priorPredictionsCompared:old.length,recorded:records.length,expectedSignalWindows:expected.length,closedWindows:closed.length,closedPredictions:closed.length-missed.length,openPredictions:predicted.filter(w=>w.state==='predicted_open').length,missed:missed.length,missedWindows:missed,score:score(predicted),bankScore:score(bankRows),accounts,book,issues};
}
export {auditSnapshot};
if(process.argv[2]){const read=p=>JSON.parse(readFileSync(p,'utf8'));const a=auditSnapshot(read(process.argv[2]),process.argv[3]?read(process.argv[3]):undefined);console.log(JSON.stringify(a,null,2));if(a.issues.length)process.exitCode=1;}
