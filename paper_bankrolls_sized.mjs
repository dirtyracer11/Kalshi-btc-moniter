function sizedPaperModule(){
 const names=['directional','moderate','conservative'];
 const riskBps={directional:500,moderate:200,conservative:100};
 const thresholds={directional:null,moderate:.01,conservative:.03};
 const fee=(n,p)=>Math.ceil(7*n*p*(100-p)/10000);
 const cents=p=>Math.ceil(100*p-1e-9);
 const valid=p=>typeof p==='number'&&Number.isFinite(p)&&p>=0&&p<=1;
 const integer=Number.isSafeInteger;
 const init=(at,modelSha,startingCents=50000,dailyLossCapCents=10000)=>({version:1,paperOnly:true,startedAt:at,modelSha,startingCents,dailyLossCapCents,riskBps:{...riskBps},thresholds:{...thresholds},assumptions:'Independent paper alternatives. Per-window all-in risk cap 5/2/1% of current equity, 10% of displayed depth per price level, maximum one-cent walk plus one-cent adverse price buffer, conservative rounded fee per level. No guaranteed fills; no real orders. Original one-contract accounts unchanged.',accounts:Object.fromEntries(names.map(n=>[n,{cashCents:startingCents,reservedCents:0,feesCents:0,payoutCents:0,wins:0,losses:0,fills:0,contracts:0,equityCents:startingCents,peakCents:startingCents,drawdownCents:0}])),windows:{}});
 const largeTicketRules=Object.freeze({minPrincipalCents:50000,maxAllInCents:100000});
 function initLargeTicket(at,modelSha) {
  const s=init(at,modelSha,500000,largeTicketRules.maxAllInCents);
  s.ticketRules={...largeTicketRules};
  s.riskBps={};
  s.assumptions='Three independent large-only paper accounts. Minimum $500 principal; maximum $1,000 including fees and $1,000 daily risk cap. Smaller fills are discarded. Same visible-depth and price constraints as the sized controls. No real orders.';
  return s;
 }
 const accountNames=s=>Object.keys(s.accounts);
 function equity(a){a.equityCents=a.cashCents+a.reservedCents;a.peakCents=Math.max(a.peakCents,a.equityCents);a.drawdownCents=Math.max(a.drawdownCents,a.peakCents-a.equityCents);}
 function plan(q,side,limit,budget){
  const opposite=side==='yes'?'no':'yes',e=q?.depthEvidence,bids=e?.bids?.[opposite],ask=q?.asks?.[side];
  if(!integer(ask)||ask<1||ask>=99||!integer(budget)||budget<1)return {reason:'invalid_ask_or_budget'};
  // Match the independent audit: modern quote retries must explicitly agree on the selected side.
  if(q.sideAgrees?.[side]===false||(q.quoteSampling&&q.sideAgrees?.[side]!==true))return {reason:'quote_book_mismatch'};
  const multiplier=bids?.bidMultiplier??e?.bidMultiplier;
  if(![1,100].includes(multiplier)||!Array.isArray(bids?.levels)||!['orderbook','orderbook_fp'].includes(bids.source)||((bids.source==='orderbook_fp')!==(multiplier===100)))return {reason:'missing_raw_depth'};
  // Reject non-decimal coercions, rather than creating simulated liquidity from malformed raw fields.
  const rawDecimal=v=>typeof v==='number'?Number.isFinite(v)&&v>=0:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(Number(v));
  const rows=[],seen=new Set();
  for(const row of bids.levels){
   if(!Array.isArray(row)||row.length!==2||row.some(v=>!rawDecimal(v)))return {reason:'invalid_depth'};
   const bid=Number(row[0])*multiplier,size=Number(row[1]);
   if(!Number.isFinite(bid)||!Number.isFinite(size)||bid<0||bid>100||size<0)return {reason:'invalid_depth'};
   const key=bid.toFixed(8);if(seen.has(key))return {reason:'duplicate_depth_level'};seen.add(key);
   if(size>0)rows.push({bookAsk:Math.ceil(100-bid-1e-8),size});
  }
  rows.sort((a,b)=>a.bookAsk-b.bookAsk);
  if(!rows.length||Math.abs(rows[0].bookAsk-ask)>1)return {reason:'quote_book_mismatch'};
  let principal=0,fees=0,quantity=0;const fills=[];
  for(const row of rows){
   const p=Math.max(ask,row.bookAsk)+1;
   if(p>=100||p>Math.min(ask+2,limit??99))continue;
   let n=Math.min(Math.floor(row.size/10+1e-9),Math.floor((budget-principal-fees)/p));
   while(n>0&&principal+fees+n*p+fee(n,p)>budget)n--;
   if(n<=0)continue;
   const f=fee(n,p);principal+=n*p;fees+=f;quantity+=n;fills.push({bookAskCents:row.bookAsk,displayedQuantity:row.size,quantity:n,priceCents:p,feeCents:f});
  }
  return quantity?{quantity,principalCents:principal,feeCents:fees,fills}:{reason:'no_affordable_liquidity_within_limit'};
 }
 const day=at=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Indiana/Indianapolis',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at*1000));
 const dailyLossCapCents=10000;
 function dailyRisk(s,n,at){
  let realized=0,pending=0;
  for(const w of Object.values(s.windows)){
   const e=w.entries?.[n];if(!e)continue;
   if(e.state==='settled'&&day(e.settledAt)===day(at))realized+=e.netCents;
   if(e.state==='pending')pending+=e.principalCents+e.feeCents;
  }
  return {realizedCents:realized,pendingRiskCents:pending,remainingCents:Math.max(0,(s.dailyLossCapCents??dailyLossCapCents)-Math.max(0,-realized)-pending)};
 }
 function record(s,ticker,o,q){
  if(s.windows[ticker]||o.signal<s.startedAt||!valid(o.p)||!valid(o.marketProbability)||!integer(o.signal)||o.close!==o.signal+600||!integer(o.observedAt)||o.observedAt<o.signal||o.observedAt>o.signal+240)return false;
  const w=s.windows[ticker]={signal:o.signal,close:o.close,p:o.p,marketProbability:o.marketProbability,predictionObservedAt:o.observedAt,signalQuote:o.quoteEvidence,execution:q,entries:{}};
  const good=q?.status==='ok'&&integer(q.quoteAt)&&integer(q.bookAt)&&q.quoteAt>=o.observedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&q.bookAt<=o.signal+240;
  for(const n of accountNames(s)){
   const a=s.accounts[n];let side,limit,edge;
   if(n==='directional')side=o.p>=.5?'yes':'no';
   else{
    const x=['yes','no'].map(side=>{const raw=side==='yes'?o.quoteEvidence?.signalYesAsk:1-o.quoteEvidence?.signalYesBid;const limit=valid(raw)?cents(raw)+1:NaN;return {side,limit,edge:(side==='yes'?o.p:1-o.p)-(limit+fee(1,limit))/100};}).filter(x=>x.limit>0&&x.limit<100&&x.edge+1e-12>=thresholds[n]).sort((a,b)=>b.edge-a.edge)[0];
    if(!x){w.entries[n]={state:'no_signal'};continue;}({side,limit,edge}=x);
   }
   const risk=dailyRisk(s,n,o.observedAt); const budget=Math.min(a.cashCents,(s.ticketRules?.maxAllInCents??Math.floor(a.equityCents*riskBps[n]/10000)),risk.remainingCents);
   const e=w.entries[n]={state:'no_fill',side,limitCents:limit??null,signalEdge:edge??null,budgetCents:budget};
   if(!risk.remainingCents){e.reason='daily_loss_limit';continue;}
   if(!good){e.reason=q?.status==='paper_paused'?q.reason:'missing_or_stale_live_quote';continue;}
   if(s.ticketRules&&budget<=s.ticketRules.minPrincipalCents){e.reason='large_ticket_budget_below_minimum';continue;}
   const p=plan(q,side,limit,budget);if(p.reason){e.reason=p.reason;continue;}
   if(s.ticketRules&&p.principalCents<s.ticketRules.minPrincipalCents){e.reason='large_ticket_depth_below_minimum';continue;}
   Object.assign(e,p,{state:'pending',entryAt:q.bookAt});
   a.cashCents-=p.principalCents+p.feeCents;a.reservedCents+=p.principalCents;a.feesCents+=p.feeCents;a.fills++;a.contracts+=p.quantity;equity(a);
  }
  return true;
 }
 function settle(s,ticker,outcome,at){
  const w=s.windows[ticker];if(!w||w.outcome||!['yes','no'].includes(outcome)||!integer(at)||at<w.close)return false;
  w.outcome=outcome;w.settledAt=at;
  for(const n of accountNames(s)){const e=w.entries[n],a=s.accounts[n];if(e.state!=='pending')continue;const win=e.side===outcome,payout=win?100*e.quantity:0;a.cashCents+=payout;a.reservedCents-=e.principalCents;a.payoutCents+=payout;a[win?'wins':'losses']++;equity(a);Object.assign(e,{state:'settled',win,payoutCents:payout,netCents:payout-e.principalCents-e.feeCents,settledAt:at});}return true;
 }
 function report(s,at,monthly){const rows=Object.values(s.windows),settled=rows.filter(w=>w.outcome);return {asOf:at,windows:rows.length,settledPredictions:settled.length,correct:settled.filter(w=>(w.p>=.5)===(w.outcome==='yes')).length,marketCorrect:settled.filter(w=>(w.marketProbability>=.5)===(w.outcome==='yes')).length,sharedOverheadUsd:monthly*12*Math.max(0,at-s.startedAt)/86400/365.2425,accounts:Object.fromEntries(accountNames(s).map(n=>[n,{...s.accounts[n],netPnlCents:s.accounts[n].equityCents-s.startingCents,dailyLossCapCents:s.dailyLossCapCents??dailyLossCapCents,dailyRisk:dailyRisk(s,n,at),pending:rows.filter(w=>w.entries[n].state==='pending').length}]))};}
 function test(){
  let count=0;const ok=(x)=>{if(!x)throw Error('sized paper assertion '+(count+1));count++;};
  const t=1800000300,o={signal:t,close:t+600,observedAt:t+1,p:.8,marketProbability:.5,quoteEvidence:{signalYesAsk:.51,signalYesBid:.49}};
  const q={status:'ok',quoteAt:t+2,bookAt:t+3,asks:{yes:51,no:51},depthEvidence:{bidMultiplier:100,bids:{no:{source:'orderbook_fp',levels:[['0.49','1000'],['0.48','1000']]},yes:{source:'orderbook_fp',levels:[['0.49','1000']]}}}};
  const s=init(t,'frozen');ok(record(s,'a',o,q));ok(!record(s,'a',o,q));
  const es=s.windows.a.entries;ok(es.directional.quantity>es.moderate.quantity&&es.moderate.quantity>es.conservative.quantity&&es.conservative.quantity>1);
  for(const n of names){const e=es[n],a=s.accounts[n];ok(e.principalCents+e.feeCents<=e.budgetCents);ok(a.cashCents+a.reservedCents+a.feesCents===50000);ok(e.fills.every(f=>f.quantity<=Math.floor(f.displayedQuantity/10)&&f.priceCents<=53));}
  ok(!settle(s,'a','yes',t+599));const restarted=JSON.parse(JSON.stringify(s));ok(settle(restarted,'a','yes',t+601));ok(!settle(restarted,'a','yes',t+602));
  for(const n of names){const e=restarted.windows.a.entries[n],a=restarted.accounts[n];ok(e.payoutCents===100*e.quantity&&a.reservedCents===0&&a.equityCents===50000+e.netCents);}
  const walk=plan(q,'yes',null,15000);ok(walk.fills.length===2&&walk.fills[1].priceCents===53);ok(plan(q,'yes',52,15000).fills.length===1);
  ok(plan(q,'yes',null,1).reason==='no_affordable_liquidity_within_limit');ok(plan({...q,depthEvidence:null},'yes',null,2500).reason==='missing_raw_depth');
  ok(plan({...q,asks:{yes:60}},'yes',null,2500).reason==='quote_book_mismatch');
  for(const bad of ['0x64','1e2',' 100','+100',true,null,{},[]]){
   const malformed=structuredClone(q);malformed.depthEvidence.bids.no.levels=[['0.49',bad]];
   ok(plan(malformed,'yes',null,2500).reason==='invalid_depth');
   malformed.depthEvidence.bids.no.levels=[[bad,'100']];
   ok(plan(malformed,'yes',null,2500).reason==='invalid_depth');
  }
  ok(plan({...q,sideAgrees:{yes:false}},'yes',null,2500).reason==='quote_book_mismatch');
  ok(plan({...q,quoteSampling:{}},'yes',null,2500).reason==='quote_book_mismatch');
  ok(plan({...q,quoteSampling:{},sideAgrees:{yes:true}},'yes',null,2500).quantity>0);
  const dup=JSON.parse(JSON.stringify(q));dup.depthEvidence.bids.no.levels.push(['0.49','100']);ok(plan(dup,'yes',null,2500).reason==='duplicate_depth_level');
  const l=init(t,'frozen');ok(record(l,'stale',o,{...q,bookAt:t+250}));ok(l.accounts.directional.fills===0);
  ok(record(l,'loss',o,q));ok(settle(l,'loss','no',t+601));ok(names.every(n=>l.accounts[n].equityCents===50000-l.windows.loss.entries[n].principalCents-l.windows.loss.entries[n].feeCents));
  ok(report(l,t+86400,27).sharedOverheadUsd>0);
  const cap=init(t,'frozen');cap.windows.old={entries:{directional:{state:'settled',settledAt:t,netCents:-9900}}};
  ok(dailyRisk(cap,'directional',t).remainingCents===100);
  ok(record(cap,'cap',o,q));ok(cap.windows.cap.entries.directional.budgetCents===100);
  cap.windows.old.entries.directional.netCents=-10000;
  ok(record(cap,'blocked',o,q));ok(cap.windows.blocked.entries.directional.reason==='daily_loss_limit');
  ok(dailyRisk(cap,'directional',t+86400).remainingCents>0);
  const large=init(t,'frozen',500000,50000);ok(large.accounts.directional.cashCents===500000);ok(dailyRisk(large,'directional',t).remainingCents===50000);
  const ticket=initLargeTicket(t,'frozen');
  ok(record(ticket,'small',o,q));ok(ticket.windows.small.entries.directional.reason==='large_ticket_depth_below_minimum');
  const deep=structuredClone(q);deep.depthEvidence.bids.no.levels=[['0.49','30000']];
  ok(record(ticket,'deep',o,deep));const e=ticket.windows.deep.entries.directional;
  ok(e.principalCents>=50000&&e.principalCents+e.feeCents<=100000);
  ok(record(ticket,'over',o,deep));ok(ticket.windows.over.entries.directional.state==='no_fill');
  ok(settle(ticket,'deep','no',t+601));ok(ticket.accounts.directional.equityCents===500000-e.principalCents-e.feeCents);
  ok(Object.keys(report(ticket,t+601,27).accounts).length===3);
  ok(names.every(n=>ticket.windows.deep.entries[n].principalCents>=50000));
  return count;
 }
 return {init,initLargeTicket,record,settle,report,test,plan};
}
const {init,initLargeTicket,record,settle,report,test,plan}=sizedPaperModule();
export {init,initLargeTicket,record,settle,report,plan};
if(process.argv.includes('--test'))console.log(JSON.stringify({sizedPaperAssertionsPassed:test()}));
