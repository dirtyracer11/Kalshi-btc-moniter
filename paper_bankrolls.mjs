function bankrollModule(){
 const names=['directional','moderate','conservative'], thresholds={directional:null,moderate:.01,conservative:.03};
 const fee=p=>Math.ceil(7*p*(100-p)/10000);
 const cents=p=>Math.ceil(100*p-1e-9);
 const valid=p=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1;
 const account=startingCents=>({cashCents:startingCents,reservedCents:0,feesCents:0,payoutCents:0,wins:0,losses:0,fills:0,equityCents:startingCents,peakCents:startingCents,drawdownCents:0});
 function init(at,modelSha,startingCents=2000){if(!Number.isSafeInteger(startingCents)||startingCents<=0)throw Error('invalid paper bankroll');return {version:1,paperOnly:true,startedAt:at,modelSha,startingCents,quantity:1,thresholds:{...thresholds},assumptions:'One hypothetical immediate fill at live ask rounded up plus one cent, only if displayed opposite bid depth supports one contract at that price. No actual fill or guarantee; assumed rounded-up taker fee 7% of price times complement. Pending equity at paid principal, not marked to market. No borrowing or replenishment.',accounts:Object.fromEntries(names.map(n=>[n,account(startingCents)])),windows:{}};}
 function equity(a){a.equityCents=a.cashCents+a.reservedCents;a.peakCents=Math.max(a.peakCents,a.equityCents);a.drawdownCents=Math.max(a.drawdownCents,a.peakCents-a.equityCents);}
 function record(s,ticker,o,q){
  if(s.windows[ticker]||o.signal<s.startedAt||!valid(o.p)||!valid(o.marketProbability)||!Number.isSafeInteger(o.signal)||o.close!==o.signal+600||!Number.isSafeInteger(o.observedAt)||o.observedAt<o.signal||o.observedAt>o.signal+240)return false;
  const w={signal:o.signal,close:o.close,p:o.p,marketProbability:o.marketProbability,predictionObservedAt:o.observedAt,signalQuote:o.quoteEvidence,execution:q,entries:{}};
  s.windows[ticker]=w;
  const good=q&&q.status==='ok'&&Number.isSafeInteger(q.quoteAt)&&Number.isSafeInteger(q.bookAt)&&q.quoteAt>=o.observedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&q.bookAt<=o.signal+240;
  for(const n of names){
   const a=s.accounts[n];let side,limit,edge;
   if(n==='directional'){side=o.p>=.5?'yes':'no';}
   else{
    const x=['yes','no'].map(side=>{const lim=cents(side==='yes'?o.quoteEvidence?.signalYesAsk:1-o.quoteEvidence?.signalYesBid)+1;return {side,limit:lim,edge:(side==='yes'?o.p:1-o.p)-(lim+fee(lim))/100};}).filter(x=>x.limit>0&&x.limit<100&&x.edge+1e-12>=thresholds[n]).sort((a,b)=>b.edge-a.edge)[0];
    if(!x){w.entries[n]={state:'no_signal'};continue;}({side,limit,edge}=x);
   }
   const e=w.entries[n]={side,limitCents:limit??null,signalEdge:edge??null,state:'no_fill'};
   if(!good){e.reason=q?.status==='paper_paused'?q.reason:'missing_or_stale_live_quote';continue;}
   if(q.sideAgrees?.[side]===false){e.reason='quote_book_mismatch';continue;}
   const ask=q.asks?.[side], cost=ask+1;
   e.askCents=ask;e.costCents=cost;
   if(!Number.isInteger(ask)||ask<=0||cost>=100){e.reason='invalid_ask';continue;}
   if(limit!=null&&cost>limit){e.reason='price_above_limit';continue;}
   const depth=q.depth?.[side];e.visibleDepth=depth;
   if(!Number.isFinite(depth)||depth<1){e.reason='insufficient_depth';continue;}
   const f=fee(cost);e.feeCents=f;
   if(a.cashCents<cost+f){e.reason='insufficient_cash';continue;}
   Object.assign(e,{state:'pending',entryAt:q.bookAt,quantity:1,feeCents:f});a.cashCents-=cost+f;a.reservedCents+=cost;a.feesCents+=f;a.fills++;equity(a);
   e.cashCents=a.cashCents;e.reservedCents=a.reservedCents;e.equityCents=a.equityCents;e.drawdownCents=a.drawdownCents;
  }
  return true;
 }
 function settle(s,ticker,outcome,at){const w=s.windows[ticker];if(!w||w.outcome||!['yes','no'].includes(outcome)||!Number.isSafeInteger(at)||at<w.close)return false;w.outcome=outcome;w.settledAt=at;
  for(const n of names){const e=w.entries[n],a=s.accounts[n];if(e.state!=='pending')continue;const win=e.side===outcome,payout=win?100:0;a.cashCents+=payout;a.reservedCents-=e.costCents;a.payoutCents+=payout;a[win?'wins':'losses']++;equity(a);Object.assign(e,{state:'settled',win,payoutCents:payout,netCents:payout-e.costCents-e.feeCents,settledAt:at,cashCents:a.cashCents,reservedCents:a.reservedCents,equityCents:a.equityCents,drawdownCents:a.drawdownCents});}return true;}
 function report(s,at,monthly){const ws=Object.values(s.windows), settled=ws.filter(w=>w.outcome), elapsed=Math.max(0,Math.floor((at+360)/900)-Math.ceil((s.startedAt+600)/900)+1);const score=rows=>({settled:rows.length,modelCorrect:rows.filter(w=>(w.p>=.5)===(w.outcome==='yes')).length,marketCorrect:rows.filter(w=>(w.marketProbability>=.5)===(w.outcome==='yes')).length,modelBrier:rows.length?rows.reduce((a,w)=>a+(w.p-Number(w.outcome==='yes'))**2,0)/rows.length:null,marketBrier:rows.length?rows.reduce((a,w)=>a+(w.marketProbability-Number(w.outcome==='yes'))**2,0)/rows.length:null});return {asOf:at,elapsedEligibleWindows:elapsed,evaluated:ws.length,missed:Math.max(0,elapsed-ws.filter(w=>w.signal+240<=at).length),liveQuoteWindows:ws.filter(w=>w.execution?.status==='ok').length,commonPredictionScore:score(settled),sharedOverheadUsd:monthly*12*Math.max(0,at-s.startedAt)/86400/365.2425,accounts:Object.fromEntries(names.map(n=>{const a=s.accounts[n], entries=ws.map(w=>w.entries[n]), filled=settled.filter(w=>w.entries[n].state==='settled');return [n,{...a,netPnlCents:a.equityCents-s.startingCents,settledFills:a.wins+a.losses,pending:entries.filter(e=>e.state==='pending').length,decisionCounts:entries.reduce((z,e)=>(z[e.reason??e.state]=(z[e.reason??e.state]??0)+1,z),{}),pairedFillWindowPredictionScore:score(filled)}];}))};}
 function test(){let n=0;const ok=x=>{if(!x)throw Error('bankroll assertion '+(n+1));n++;};const t=1800000300, s=init(t,'frozen');const o={signal:t,close:t+600,observedAt:t+1,p:.8,marketProbability:.5,quoteEvidence:{signalYesAsk:.51,signalYesBid:.49}},q={status:'ok',quoteAt:t+2,bookAt:t+3,asks:{yes:51,no:51},depth:{yes:1,no:1}};ok(record(s,'a',o,q));ok(names.every(k=>s.accounts[k].cashCents===1946&&s.accounts[k].reservedCents===52));ok(!record(s,'a',o,q));ok(!settle(s,'a','yes',t+599));ok(settle(s,'a','yes',t+601));ok(names.every(k=>s.accounts[k].cashCents===2046&&s.accounts[k].wins===1&&s.accounts[k].reservedCents===0));ok(!settle(s,'a','yes',t+602));ok(!record(s,'old',{...o,signal:t-1,close:t+599},q));ok(record(s,'noedge',{...o,p:.5},q));ok(s.windows.noedge.entries.moderate.state==='no_signal');ok(s.windows.noedge.entries.directional.state==='pending');ok(settle(s,'noedge','no',t+602));ok(s.accounts.directional.cashCents===1992&&s.accounts.directional.drawdownCents===54);ok(record(s,'stale',o,{...q,bookAt:t+250}));ok(s.windows.stale.entries.directional.reason==='missing_or_stale_live_quote');ok(record(s,'depth',o,{...q,depth:{yes:0,no:0}}));ok(s.windows.depth.entries.directional.reason==='insufficient_depth');ok(record(s,'mismatch',o,{...q,sideAgrees:{yes:false,no:true}}));ok(s.windows.mismatch.entries.directional.reason==='quote_book_mismatch');const z=init(t,'frozen');z.accounts.directional.cashCents=1;ok(record(z,'poor',o,q));ok(z.windows.poor.entries.directional.reason==='insufficient_cash'&&z.accounts.directional.cashCents===1);ok(z.accounts.moderate.fills===1);ok(report(s,t+900,27).commonPredictionScore.settled===2);ok(report(s,t+900,27).accounts.directional.netPnlCents===-8);const big=init(t,'frozen',50000);ok(names.every(k=>big.accounts[k].cashCents===50000));ok(record(big,'a',o,q));ok(settle(big,'a','yes',t+601));ok(names.every(k=>big.accounts[k].cashCents===50046));ok(report(big,t+900,27).accounts.directional.netPnlCents===46);ok(s.startingCents===2000&&big.startingCents===50000);return n;}
 return {init,record,settle,report,test};
}
const {init,record,settle,report,test}=bankrollModule();
export {init,record,settle,report};
if(process.argv.includes('--test'))console.log(JSON.stringify({bankrollAssertionsPassed:test()}));
