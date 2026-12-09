import {createHash} from 'node:crypto';
import * as bankroll from './paper_bankrolls.mjs';
import * as sized from './paper_bankrolls_sized.mjs';
import {checkPaperGate,localAllowsEntries} from './paper_gate.mjs';
import {readDepth,samplePaperQuote} from './paper_depth.mjs';
import {verifyPaperBalances} from './paper_ledger_integrity.mjs';
import {selectMarkets,coverage,expectedTicker,predictionCoverage} from './live_diagnostics.mjs';
import {scorePredictions,applyPublicSettlement} from './live_prediction_outcomes.mjs';
import {readFileSync,writeFileSync,existsSync,renameSync} from 'node:fs';
const file='research-status/live-paper.json', read=p=>JSON.parse(readFileSync(p,'utf8'));
const paperPaused=()=>!localAllowsEntries();
const now=()=>Math.floor(Date.now()/1000), clamp=p=>Math.max(.005,Math.min(.995,p));
const ledger=existsSync(file)?read(file):{started:now(),observations:{},paperOnly:true};
const modelBytes=readFileSync('contract_spot_research_2026-12-01.json');
const modelBlobSha=createHash('sha1').update('blob '+modelBytes.length+'\0').update(modelBytes).digest('hex');
const model=JSON.parse(modelBytes.toString('utf8')).models.quotePlusSpot;
const monthly=Number(read('operating_costs.json').total);
ledger.bankrollResearch??=bankroll.init(now(),'9acbc6758ded8bc020579e1fc98fe6acc05c240e');
const bank=ledger.bankrollResearch;
// Independent prospective capital-size control; no replay or larger assumed fills.
ledger.bankrollResearch500??=bankroll.init(now(),bank.modelSha,50000);
const bank500=ledger.bankrollResearch500;
if(bank500.startingCents!==50000||bank500.paperOnly!==true)throw Error('invalid $500 paper experiment');
// New prospective experiment; preserve both one-contract controls and their records.
ledger.bankrollResearch500Sized??=sized.init(now(),bank.modelSha);
const bankSized=ledger.bankrollResearch500Sized;
if(bankSized.startingCents!==50000||bankSized.paperOnly!==true)throw Error('invalid sized paper experiment');
ledger.bankrollResearch5000Sized??=sized.init(now(),bank.modelSha,500000,50000);
const bankLarge=ledger.bankrollResearch5000Sized;
if(bankLarge.startingCents!==500000||bankLarge.dailyLossCapCents!==50000||bankLarge.paperOnly!==true)throw Error('invalid large paper experiment');
// Start the three large-ticket accounts prospectively.
ledger.bankrollResearchLargeTicket??=sized.initLargeTicket(now(),bank.modelSha);
const ticket=ledger.bankrollResearchLargeTicket;
if(ticket.startingCents!==500000||ticket.dailyLossCapCents!==100000||ticket.ticketRules?.minPrincipalCents!==50000||ticket.ticketRules?.maxAllInCents!==100000||ticket.paperOnly!==true||!['directional','moderate','conservative'].every(n=>Object.hasOwn(ticket.accounts,n))||Object.keys(ticket.accounts).length!==3)throw Error('invalid large-ticket paper experiment');
const experiments=[
 {bank,api:bankroll,key:'20-single'}, {bank:bank500,api:bankroll,key:'500-single'},
 {bank:bankSized,api:sized,key:'500-sized'},
 {bank:bankLarge,api:sized,key:'5000-sized'}, {bank:ticket,api:sized,key:'large-ticket-only'}
].map(x=>({...x,modelMatches:x.bank.modelSha===modelBlobSha}));
// Public GET only. Kalshi fallback hosts share one persistent rate-limit cooldown.
function makePublicGetter(fetchFn,clock,wait,cooldowns,deadline,timeoutSignal){
 return async function get(base,path,params={}){
  const u=new URL(base+path);for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
  const key=u.hostname.endsWith('kalshi.com')?'kalshi':u.hostname;
  const callDeadline=Math.min(deadline(),clock()+15000);
  async function pause(ms){if(clock()+ms>=callDeadline)throw Error('request deadline before retry');if(ms>0)await wait(ms);}
  for(let i=0;i<3;i++){
   await pause(Math.max(0,(cooldowns[key]?.until??0)-clock()));
   const remaining=callDeadline-clock();if(remaining<=0)throw Error('request deadline elapsed');
   try{
    const r=await fetchFn(u,{method:'GET',signal:timeoutSignal(Math.max(1,Math.min(8000,remaining)))});
    if(r.status===429){
     const streak=Math.min(10,(cooldowns[key]?.streak??0)+1),raw=r.headers.get('Retry-After');
     const seconds=raw!==null&&raw.trim()!==''?Number(raw):NaN;
     const retryMs=Number.isFinite(seconds)&&seconds>=0?seconds*1000:raw?Date.parse(raw)-clock():NaN;
     cooldowns[key]={streak,until:clock()+Math.max(1000*2**(streak-1),Number.isFinite(retryMs)?retryMs:0)};
     throw Object.assign(Error('HTTP 429'),{rateLimited:true});
    }
    if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{permanent:r.status<500});
    const result=await r.json();delete cooldowns[key];
    if(clock()>=callDeadline)throw Object.assign(Error('response after deadline'),{permanent:true});
    return result;
   }catch(e){if(e.permanent||i===2)throw e;if(!e.rateLimited)await pause(500*2**i);}
  }
 };
}
ledger.publicRetryCooldowns??={};
let requestDeadline=Infinity;
const get=makePublicGetter(fetch,Date.now,ms=>new Promise(r=>setTimeout(r,ms)),ledger.publicRetryCooldowns,()=>requestDeadline,ms=>AbortSignal.timeout(ms));
async function publicKalshi(get,path,params={},accept=()=>true,report=()=>{}){
 const hosts=['https://external-api.kalshi.com/trade-api/v2','https://api.elections.kalshi.com/trade-api/v2'];
 let first,firstError,second,secondError;
 try{first=await get(hosts[0],path,params);if(accept(first))return first;}catch(e){firstError=e;}
 try{second=await get(hosts[1],path,params);if(accept(second)){report('recovered');return second;}}catch(e){secondError=e;}
 report('unresolved');
 if(first!==undefined)return first;
 if(second!==undefined)return second;
 throw Error('Both public hosts failed: '+String(firstError)+'; '+String(secondError));
}
const kal=(p,q,accept)=>publicKalshi(get,p,q,accept,state=>{const s=ledger.scanStats;s.publicHostFallbacks??={recovered:0,unresolved:0};s.publicHostFallbacks[state]++;});

async function marketWithEventFallback(kal,ticker,accept,report=()=>{}){
 const eventTicker=ticker.replace(/-\d{2}$/,'');
 let primaryError;
 try{const r=await kal('/markets/'+encodeURIComponent(ticker),{},x=>x?.market?.ticker===ticker&&accept(x.market));if(r?.market?.ticker===ticker&&accept(r.market))return r.market;primaryError=Error('Market response not eligible');}catch(e){primaryError=e;}
 function candidate(r){
  if(r?.event?.event_ticker!==eventTicker||r.event.series_ticker!=='KXBTC15M')return null;
  const markets=r.event.markets??r.markets;
  if(!Array.isArray(markets))return null;
  const matches=markets.filter(m=>m?.ticker===ticker&&m.event_ticker===eventTicker);
  return matches.length===1&&accept(matches[0])?matches[0]:null;
 }
 try{const r=await kal('/events/'+encodeURIComponent(eventTicker),{with_nested_markets:true},x=>!!candidate(x));const m=candidate(r);if(m){report('recovered');return m;}throw Error('No eligible exact event market');}catch(e){report('unresolved');throw Error('Market and event lookup failed: '+String(primaryError)+'; '+String(e));}
}
const eventRecovery=state=>{const s=ledger.scanStats;s.eventLookupFallbacks??={recovered:0,unresolved:0};s.eventLookupFallbacks[state]++;};
const price=(x,key)=>{const raw=x?.[key+'_dollars']??x?.[key];if(raw==null||String(raw).trim()==='')throw Error('missing quote');const valid=typeof raw==='number'?Number.isFinite(raw)&&raw>=0:typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)&&Number.isFinite(Number(raw));if(!valid)throw Error('bad quote');const v=x[key+'_dollars']!=null?Number(raw):Number(raw)/100;if(!Number.isFinite(v)||v<0||v>1)throw Error('bad quote');return v};
async function bankQuote(ticker,recordPartial){
 const quoteRequestAt=now();const response=await kal('/markets/'+encodeURIComponent(ticker),{},x=>x?.market?.ticker===ticker);const quoteAt=now(),m=response?.market;
 // A missing or wrong market is not evidence that the requested market closed.
 // Preserve the returned identity, retry the pair, and never read depth for it.
 if(m?.ticker!==ticker)return {status:'market_identity_mismatch',ticker,returnedTicker:m?.ticker??null,marketStatus:m?.status??null,quoteRequestAt,quoteAt,rawMarketAsks:{yes:m?.yes_ask_dollars??m?.yes_ask??null,no:m?.no_ask_dollars??m?.no_ask??null}};
 if(!['active','open'].includes(m.status))return {status:'not_active',ticker,marketStatus:m.status,quoteRequestAt,quoteAt};
 const partial={ticker,marketStatus:m.status,quoteRequestAt,quoteAt,rawMarketAsks:{yes:m.yes_ask_dollars??m.yes_ask??null,no:m.no_ask_dollars??m.no_ask??null},rawMarketAskFields:{yes:m.yes_ask_dollars!=null?'yes_ask_dollars':'yes_ask',no:m.no_ask_dollars!=null?'no_ask_dollars':'no_ask'}};
 recordPartial?.(partial);
 const rawAsks=Object.fromEntries(['yes','no'].map(side=>[side,price(m,side+'_ask')]));
 const asks=Object.fromEntries(['yes','no'].map(side=>[side,Math.ceil(100*rawAsks[side]-1e-9)]));
 const bookRequestAt=now();recordPartial?.({...partial,rawAsks,asks,bookRequestAt});
 const book=await kal('/markets/'+encodeURIComponent(ticker)+'/orderbook',{depth:10}),bookAt=now();
 const {depthEvidence,depth,sideAgrees,askGapCents}=readDepth(asks,book);
 return {status:'ok',source:'Kalshi public market and orderbook GET',ticker,marketStatus:m.status,quoteRequestAt,quoteAt,bookRequestAt,bookAt,rawMarketAsks:partial.rawMarketAsks,rawMarketAskFields:partial.rawMarketAskFields,rawAsks,asks,depth,depthEvidence,sideAgrees,askGapCents};
}
const fee=p=>Math.ceil(7*p*(100-p)/10000);
function prediction(x,mid){const z=[1,...x.map((v,j)=>Math.max(-5,Math.min(5,(v-model.mean[j])/model.sd[j])))];const p=clamp(mid);return clamp(1/(1+Math.exp(-Math.log(p/(1-p))-model.w.reduce((s,v,j)=>s+v*z[j],0))));}
const errors=[];
ledger.scanStats??={attempted:0,successful:0,failed:0,marketErrors:0,historyStart:now()};
ledger.scanStats.attempted++;
const scanStarted=now();
ledger.decisions??={};
function decision(ticker,state,extra={}){const old=ledger.decisions[ticker]??{};ledger.decisions[ticker]={...old,...extra,state,firstSeen:old.firstSeen??now(),lastSeen:now(),checks:(old.checks??0)+1};}
for(const [ticker,o] of Object.entries(ledger.observations)){
 if(o.predictionOutcome||now()<o.close||!['pending','settled','no_signal','no_fill'].includes(o.state))continue;
 try{const m=await marketWithEventFallback(kal,ticker,m=>['settled','finalized'].includes(m.status)&&['yes','no'].includes(m.result)&&m.is_provisional!==true,eventRecovery);
 if(m?.ticker!==ticker)throw Error('Settlement ticker mismatch');
 applyPublicSettlement(o,m,now());
 }catch(e){errors.push({ticker,error:String(e)});}
}
for(const [ticker,o] of Object.entries(ledger.observations))if(o.predictionOutcome)for(const x of experiments)x.api.settle(x.bank,ticker,o.predictionOutcome,o.predictionSettledAt);
let markets=[],primary=[],fallback=[];
ledger.scanStats.fallbackRequests??=0;ledger.scanStats.emptyActiveScans??=0;
try{const response=await kal('/markets',{series_ticker:'KXBTC15M',status:'open',limit:100});if(!Array.isArray(response.markets)||response.cursor)throw Error('incomplete market list');primary=response.markets;markets=selectMarkets(primary,[],now());if(!markets.some(m=>Date.parse(m.close_time)/1000===Math.floor(now()/900)*900+900)){ledger.scanStats.fallbackRequests++;const t=now();const q=await kal('/markets',{series_ticker:'KXBTC15M',min_close_ts:t-1,max_close_ts:t+1800,limit:100},x=>Array.isArray(x?.markets)&&!x.cursor&&selectMarkets([],x.markets,t).some(m=>Date.parse(m.close_time)/1000===Math.floor(t/900)*900+900));if(!Array.isArray(q.markets)||q.cursor)throw Error('incomplete close-time list');fallback=q.markets;markets=selectMarkets(primary,fallback,now());}if(!markets.length)ledger.scanStats.emptyActiveScans++;ledger.scanStats.successful++;}catch(e){ledger.scanStats.failed++;errors.push({stage:'market-list',error:String(e)});}
// Independent direct lookup if list discovery misses the expected active window.
const targetClose=Math.floor(now()/900)*900+900,targetTicker=expectedTicker(targetClose);
if(now()>=targetClose-600&&!ledger.observations[targetTicker]&&!markets.some(m=>Date.parse(m.close_time)/1000===targetClose)){
 try{const market=await marketWithEventFallback(kal,targetTicker,m=>selectMarkets([m],[],now()).some(x=>Date.parse(x.close_time)/1000===targetClose),eventRecovery);const found=selectMarkets([market],[],now()).filter(m=>m.ticker===targetTicker&&Date.parse(m.close_time)/1000===targetClose);if(found.length)markets.push(...found);else decision(targetTicker,'direct_lookup_not_active',{close:targetClose,signal:targetClose-600});}catch(e){decision(targetTicker,'direct_lookup_error',{close:targetClose,signal:targetClose-600,error:String(e)});errors.push({ticker:targetTicker,stage:'expected-market-lookup',error:String(e)});}
}
ledger.scanStats.activeWindowChecks??={present:0,absent:0};ledger.scanStats.activeWindowChecks[markets.some(m=>Date.parse(m.close_time)/1000===targetClose)?'present':'absent']++;
ledger.lastScan={at:now(),primaryReturned:primary.length,fallbackReturned:fallback.length,openMarkets:markets.length,markets:markets.filter(m=>m.ticker?.startsWith('KXBTC15M-')).map(m=>({ticker:m.ticker,close:m.close_time,status:m.status,yesAsk:m.yes_ask_dollars??m.yes_ask,noAsk:m.no_ask_dollars??m.no_ask}))};
for(const m of markets){
 const close=Date.parse(m.close_time)/1000,signal=close-600;
 if(!m.ticker?.startsWith('KXBTC15M-'))continue;
 if(ledger.observations[m.ticker]){decision(m.ticker,ledger.observations[m.ticker].state,{close,signal});continue;}
 if(!Number.isFinite(close)){decision(m.ticker,'invalid_close');continue;}
 if(now()<signal){decision(m.ticker,'waiting_for_entry_window',{close,signal});continue;}
 if(now()>=close)continue; // Prediction-only recovery remains eligible until close; fills retain original deadline.
 decision(m.ticker,'evaluating',{close,signal});
 requestDeadline=close*1000;
 try{const {candlesticks:cs}=await kal('/series/KXBTC15M/markets/'+encodeURIComponent(m.ticker)+'/candlesticks',{start_ts:close-780,end_ts:signal,period_interval:1});
 const q=t=>{const c=cs.filter(v=>v.end_period_ts===t);if(c.length!==1)throw Error('missing signal candle');return {bid:price(c[0].yes_bid,'close'),ask:price(c[0].yes_ask,'close')};};
 const prev=q(close-720),cur=q(signal),mid=(cur.bid+cur.ask)/2;if(prev.bid>prev.ask||cur.bid>cur.ask)throw Error('crossed signal quote');
 const last=signal-120,iso=t=>new Date(t*1000).toISOString();
 const raw=await get('https://api.exchange.coinbase.com','/products/BTC-USD/candles',{granularity:60,start:iso(last-3600),end:iso(last+60)});
 const map=new Map(raw.map(c=>[c[0],c])),a=Array.from({length:61},(_,i)=>map.get(last-(60-i)*60));
 if(a.some(c=>!c||!c.every(Number.isFinite)||c[4]<=0)){decision(m.ticker,'missing_spot_data',{missing:a.filter(c=>!c).length});continue;}
 const ret=n=>Math.log(a[60][4]/a[60-n][4])*1000,recent=a.slice(-15),rv=Math.sqrt(recent.slice(1).reduce((s,c,i)=>s+Math.log(c[4]/recent[i][4])**2,0))*1000;
 const v=a.slice(-5).reduce((s,c)=>s+c[5],0),base=a.slice(0,-5).reduce((s,c)=>s+c[5],0)/56*5;
 const signalFeatures=[100*(mid-(prev.bid+prev.ask)/2),100*(cur.ask-cur.bid),ret(3),ret(15),ret(60),rv,Math.log((v+1)/(base+1))];
 const p=prediction(signalFeatures,mid);
 const choices=['yes','no'].map(side=>{const limit=Math.ceil(100*(side==='yes'?cur.ask:1-cur.bid)-1e-9)+1;return {side,limit,edge:(side==='yes'?p:1-p)-(limit+fee(limit))/100};}).filter(c=>c.limit>0&&c.limit<100&&c.edge>=.03).sort((a,b)=>b.edge-a.edge);
 const o={close,signal,observedAt:now(),p,marketProbability:mid,signalFeatures,modelBlobSha,quoteEvidence:{source:'Kalshi public one-minute quote candles',signalEnd:signal,signalYesBid:cur.bid,signalYesAsk:cur.ask,previousEnd:close-720,previousYesBid:prev.bid,previousYesAsk:prev.ask,spotSource:'Coinbase BTC-USD candles (predictors only)'},regime:ret(15)>2?'rising':ret(15)<-2?'falling':'sideways',state:'no_signal',reason:'edge_below_threshold'};
 if(now()>=close){decision(m.ticker,'data_error',{error:'prediction completed after close'});continue;}
 ledger.observations[m.ticker]=o;
 decision(m.ticker,o.state,{reason:o.reason,p:o.p});
 if(o.observedAt>signal+240){o.reason='prediction_only_after_entry_deadline';decision(m.ticker,o.state,{reason:o.reason,p:o.p});continue;}
 requestDeadline=(signal+240)*1000;
 const eligibleExperiments=experiments.filter(x=>x.modelMatches&&signal>=x.bank.startedAt&&!x.bank.windows[m.ticker]);
 if(choices.length||eligibleExperiments.length){
  let q;
  if(!paperPaused()){
   q=await samplePaperQuote({read:recordPartial=>bankQuote(m.ticker,recordPartial),clock:Date.now,
    wait:ms=>new Promise(r=>setTimeout(r,ms)),deadlineMs:requestDeadline});
   if(q.status==='error')errors.push({ticker:m.ticker,stage:'bankroll-quote',error:'No usable paired quote snapshot'});
  }
  const gate=now()+5<=signal+240?await checkPaperGate():{allows:false,reason:'execution_deadline'};
  ledger.lastPaperGate={...gate,checkedAt:now()};
  if(!gate.allows||now()>signal+240)q={status:'paper_paused',reason:gate.allows?'execution_deadline':gate.reason,quoteSampling:q?.quoteSampling};
  q??={status:'paper_paused',reason:'local_paper_pause'};
  if(choices.length){
   const c=choices[0],ask=q.asks?.[c.side],depth=q.depth?.[c.side];
   const usable=q.status==='ok'&&q.quoteAt>=o.observedAt&&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&q.bookAt<=signal+240;
   if(usable){
    o.visibleDepth=depth;
    o.executionEvidence={source:q.source,observedAt:q.bookAt,side:c.side,askCents:ask,depth,limitCents:c.limit};
   }
   Object.assign(o,{side:c.side,limit:c.limit,observedAsk:ask,state:'no_fill',
    reason:!usable?(q.reason??'missing_or_stale_live_quote'):!q.sideAgrees[c.side]?'quote_book_mismatch':ask+1>c.limit?'price_above_limit':depth<1?'insufficient_depth':'entry_not_available'});
   if(usable&&q.sideAgrees[c.side]&&ask>0&&ask+1<=c.limit&&depth>=1){
    const cost=ask+1;Object.assign(o,{state:'pending',reason:'simulated_fill',costCents:cost,feeCents:fee(cost),entryAt:q.bookAt});
   }
  }
  for(const x of eligibleExperiments)x.api.record(x.bank,m.ticker,o,q);
 }
 ledger.observations[m.ticker]=o;decision(m.ticker,o.state,{reason:o.reason,p:o.p,visibleDepth:o.visibleDepth});
 }catch(e){errors.push({ticker:m.ticker,error:String(e)});decision(m.ticker,'data_error',{error:String(e)});}finally{requestDeadline=Infinity;}
}
const all=Object.values(ledger.observations),done=all.filter(o=>o.state==='settled'),net=done.reduce((s,o)=>s+o.netCents,0)/100,overhead=monthly*12*(now()-ledger.started)/86400/365.2425;
ledger.summary={paperEntriesPaused:paperPaused(),observed:all.length,pending:all.filter(o=>o.state==='pending').length,settled:done.length,wins:done.filter(o=>o.win).length,winRate:done.length?done.filter(o=>o.win).length/done.length:null,afterFeesUsd:net,allocatedOverheadUsd:overhead,afterOverheadUsd:net-overhead,updatedAt:now(),limitations:'Hypothetical fills at observed public ask plus buffer; no order placement or depth guarantee. Scheduled sampling can miss windows. Assumed fees.'};
const ordered=done.sort((a,b)=>a.close-b.close);let equity=0,peak=0,drawdown=0;for(const o of ordered){equity+=o.netCents;peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak-equity);}ledger.summary.drawdownUsd=drawdown/100;ledger.summary.regimes=Object.fromEntries(['rising','falling','sideways'].map(k=>{const a=done.filter(o=>o.regime===k);return [k,{trades:a.length,wins:a.filter(o=>o.win).length,netUsd:a.reduce((s,o)=>s+o.netCents,0)/100}]}));for(const [ticker,d] of Object.entries(ledger.decisions)){if(d.state==='waiting_for_entry_window'&&now()>d.signal+240)decision(ticker,'missed_entry_window');if(ledger.observations[ticker]?.state==='settled')decision(ticker,'settled');}ledger.summary.decisionCounts=Object.values(ledger.decisions).reduce((a,d)=>(a[d.state]=(a[d.state]??0)+1,a),{});ledger.scanStats.marketErrors+=errors.filter(e=>e.ticker).length;
ledger.summary.scans={...ledger.scanStats};ledger.summary.fills=done.length+ledger.summary.pending;ledger.summary.losses=done.length-ledger.summary.wins;ledger.summary.feesUsd=all.filter(o=>['pending','settled'].includes(o.state)).reduce((n,o)=>n+o.feeCents,0)/100;ledger.summary.evaluatedContracts=all.length;ledger.summary.knownMissedWindows=ledger.summary.decisionCounts.missed_entry_window??0;
// Count elapsed windows independently of market discovery, including completely unobserved windows.
Object.assign(ledger.summary,coverage(ledger.scanStats.historyStart,scanStarted,ledger.decisions,ledger.observations));
ledger.summary.predictionScoring=scorePredictions(ledger.observations);
const latestSettled=all.filter(o=>['yes','no'].includes(o.predictionOutcome)&&finiteProbability(o.p)&&finiteProbability(o.marketProbability)).sort((a,b)=>b.close-a.close).slice(0,96);
function finiteProbability(p){return Number.isFinite(p)&&p>=0&&p<=1;}
ledger.summary.latest96SettledScoring=scorePredictions(latestSettled);
ledger.predictionCoverage=predictionCoverage(ledger.scanStats.historyStart,now(),ledger.decisions,ledger.observations);
for(const x of experiments){
 x.bank.summary=x.api.report(x.bank,now(),monthly);
 x.bank.summary.modelPinMatches=x.modelMatches;
 for(const [strategy,a] of Object.entries(x.bank.summary.accounts)){
  const entries=Object.values(x.bank.windows).map(w=>w.entries[strategy]).filter(Boolean);
  a.settledAfterFeesCents=entries.filter(e=>e.state==='settled').reduce((n,e)=>n+e.netCents,0);
  a.pendingFeesCents=entries.filter(e=>e.state==='pending').reduce((n,e)=>n+e.feeCents,0);
 }
 if(!x.modelMatches)errors.push({stage:'bankroll-model-pin',experiment:x.key,error:'Frozen model changed; prospective entries disabled, existing settlements preserved'});
}
// Compare forward activity from a common start, not the older cohorts' head
// starts. These are alternative simulations, not 12 simultaneous real fills.
const competitionStart=ticket.startedAt;
const competitionAt=now();
const competitionOverhead=monthly*12*Math.max(0,competitionAt-competitionStart)/86400/365.2425;
const competitionPredictions=all.filter(o=>o.signal>=competitionStart);
ledger.paperCompetition={paperOnly:true,startedAt:competitionStart,asOf:competitionAt,
 standaloneOverheadUsd:competitionOverhead,predictionScoring:scorePredictions(competitionPredictions),
 accounts:experiments.filter(x=>x.bank!==bank).flatMap(x=>Object.keys(x.bank.accounts).map(strategy=>{
  const windows=Object.values(x.bank.windows).filter(w=>w.signal>=competitionStart);
  const entries=windows.map(w=>w.entries[strategy]).filter(Boolean);
  const settled=entries.filter(e=>e.state==='settled');
  const pending=entries.filter(e=>e.state==='pending');
  const decisions={};
  for(const e of entries){const k=e.state==='no_fill'?(e.reason??'no_fill'):e.state;decisions[k]=(decisions[k]??0)+1;}
  const realizedCents=settled.reduce((total,e)=>total+e.netCents,0);
  return {group:x.key,strategy,initialBankrollUsd:x.bank.startingCents/100,seen:entries.length,decisionCounts:decisions,
   fills:settled.length+pending.length,pending:pending.length,
   pendingFeesUsd:pending.reduce((n,e)=>n+e.feeCents,0)/100,
   settled:settled.length,wins:settled.filter(e=>e.win).length,
   afterFeesUsd:realizedCents/100,afterAllocatedOverheadUsd:realizedCents/100-competitionOverhead,
   feesUsd:entries.filter(e=>['pending','settled'].includes(e.state)).reduce((total,e)=>total+e.feeCents,0)/100};
 }))};
ledger.summary.reconciledPaperAccounts=verifyPaperBalances(experiments);
ledger.errors=errors;writeFileSync(file+'.tmp',JSON.stringify(ledger,null,2)+'\n');renameSync(file+'.tmp',file);console.log(JSON.stringify(ledger.summary));if(errors.some(e=>e.stage==='market-list'))process.exitCode=2;
