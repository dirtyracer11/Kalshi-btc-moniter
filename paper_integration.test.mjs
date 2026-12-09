import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {readDepth,samplePaperQuote,testRetryTimestamps} from './paper_depth.mjs';
import {verifyPaperBalances} from './paper_ledger_integrity.mjs';
import {update} from './spot_forecast.mjs';
import {auditQuoteSources,testQuoteSources} from './audit_quote_sources.mjs';

test('checks depth per side and rejects mismatches or corrupt rows',()=>{
 const d=readDepth({yes:51,no:52},{orderbook_fp:{no_dollars:[['0.49','20']]},orderbook:{yes:[[48,30]]}});
 assert.deepEqual(d.depth,{yes:20,no:30});
 assert.equal(d.depthEvidence.bids.yes.bidMultiplier,1);
 assert.equal(readDepth({yes:51},{orderbook:{no:[[42,100]]}}).sideAgrees.yes,false);
 assert.equal(readDepth({yes:51},{orderbook:{no:[[49,200],[49,300]]}}).depth.yes,0);
 assert.equal(readDepth({yes:51},{orderbook:{no:[[48,100]]}}).depth.yes,0);
});

test('retries paired mismatches, stops on match, and fails closed at cutoff',async()=>{
 let now=10000,calls=0;
 const pair=(yes,no)=>({status:'ok',quoteAt:Math.floor(now/1000),bookAt:Math.floor(now/1000),sideAgrees:{yes,no}});
 const options={clock:()=>now,wait:async ms=>{now+=ms;},deadlineMs:30000};
 const samples=[[false,false],[true,false],[true,true]];
 const r=await samplePaperQuote({...options,read:async()=>pair(...samples[calls++])});
 assert.equal(calls,3);
 assert.deepEqual(r.sideAgrees,{yes:true,no:true});
 assert.equal(r.quoteSampling.attempts.length,3);
 const cutoff=await samplePaperQuote({...options,deadlineMs:now+5900,read:async()=>pair(false,false)});
 assert.equal(cutoff.quoteSampling.attempts.length,1);
 assert.deepEqual(cutoff.sideAgrees,{yes:false,no:false});
 const closed=await samplePaperQuote({...options,read:async()=>({status:'not_active'})});
 assert.equal(closed.status,'not_active');
 assert.equal(closed.quoteSampling.attempts.length,1);
});

test('spot forecasts get their full lead and score only after target close',()=>{
 const legacy={horizonMinutes:1,reference:60,referencePrice:101,target:120,createdAt:167,prediction:'up'};
 const source={rows:{0:{close:100},60:{close:101},120:{close:102},180:{close:99}}};
 const state=update(source,{forward:{legacy}},167);
 const fresh=state.forward['v2:60:1'];
 assert.equal(legacy.leadSeconds,13);
 assert.equal(fresh.leadSeconds,73);
 assert.equal(fresh.targetCloseAt,240);
 assert.equal(state.summary.forward[1].recorded,1);
 assert.equal(state.summary.shortLeadLegacy[1].recorded,1);
 update(source,state,239);
 assert.equal(fresh.outcome,undefined);
 update(source,state,240);
 assert.equal(fresh.outcome,'down');
 assert.equal(legacy.outcome,'up');
});

test('real paper entry point: 12 accounts, pause, settlement on restart, and recovery',t=>{
 const dir=mkdtempSync(join(tmpdir(),'paper-fixture-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const root=new URL('./',import.meta.url);
 for(const f of ['contract_spot_research_2026-12-01.json','operating_costs.json'])
  copyFileSync(new URL(f,root),join(dir,f));
 mkdirSync(join(dir,'research-status'));
 writeFileSync(join(dir,'paper-control.json'),'{"pauseNewEntries":false}');
 const entry=fileURLToPath(new URL('live_paper.mjs',root));
 const fixture=join(dir,'fixture.mjs');
 writeFileSync(fixture,`
 import {expectedTicker} from ${JSON.stringify(new URL('live_diagnostics.mjs',root).href)};
 const at=Number(process.env.SCAN_AT), close=Math.floor(at/900)*900+900, signal=close-600;
 Date.now=()=>at*1000;
 const ticker=expectedTicker(close), active={ticker,status:'active',close_time:new Date(close*1000).toISOString(),yes_ask:51,no_ask:51};
 let bookReads=0;
 globalThis.fetch=async(u,opts)=>{
  if(opts?.method&&opts.method!=='GET')throw Error('Unexpected non-read request');
  u=new URL(u);let body;
  if(u.hostname==='raw.githubusercontent.com'){
   if(process.env.FIXTURE_GATE==='error')throw Error('fixture offline');
   body={pauseNewEntries:process.env.FIXTURE_GATE==='paused'};
  }else if(u.hostname==='api.exchange.coinbase.com'){
   body=Array.from({length:61},(_,i)=>[signal-120-(60-i)*60,100,101,100,100,1]);
  }else if(u.pathname.endsWith('/candlesticks')){
   body={candlesticks:[close-720,signal].map(end_period_ts=>({end_period_ts,yes_bid:{close:87},yes_ask:{close:88}}))};
  }else if(u.pathname.endsWith('/orderbook')){
   const level=process.env.FIXTURE_BOOK==='retry'&&bookReads++===0?'0.40':'0.49';
   body={orderbook_fp:{yes_dollars:[[level,'30000']],no_dollars:[[level,'30000']]}};
  }else if(u.pathname.endsWith('/markets'))body={markets:[active]};
  else if(u.pathname.endsWith('/markets/'+ticker))body={market:active};
  else if(u.pathname.includes('/markets/'))body={market:{ticker:u.pathname.split('/').at(-1),status:'settled',result:'yes'}};
  else throw Error('Unexpected fixture URL '+u);
  return new Response(JSON.stringify(body));
 };`);
 const base=Math.ceil(1800000000/900)*900;
 function run(at,gate,book=''){
  const child=spawnSync(process.execPath,['--import',fixture,entry],{cwd:dir,encoding:'utf8',
   env:{...process.env,SCAN_AT:String(at),FIXTURE_GATE:gate,FIXTURE_BOOK:book,GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'example/repo'}});
  assert.equal(child.status,0,child.stdout+child.stderr);
  const l=JSON.parse(readFileSync(join(dir,'research-status/live-paper.json'),'utf8'));
  assert.deepEqual(l.errors,[]);
  assert.equal(l.paperCompetition.accounts.length,12);
  assert.equal(l.summary.reconciledPaperAccounts.accounts,15);
  return l;
 }
 run(base+1,'open'); // Initialize before first signal.
 let l=run(base+310,'open','retry');
 const group=()=>l.bankrollResearchLargeTicket;
 assert.equal(group().paperOnly,true);
 const first=Object.values(group().windows)[0];
 const active=Object.values(first.entries).find(e=>e.state==='pending');
 assert.ok(active?.principalCents>=50000);
 assert.equal(first.execution.quoteSampling.attempts.length,2);
 assert.equal(first.execution.quoteSampling.attempts[0].askGapCents.yes,-9);
 assert.equal(group().summary.accounts.directional.settledAfterFeesCents,0);
 assert.equal(group().summary.accounts.directional.pendingFeesCents,active.feeCents);
 assert.deepEqual(first.execution.quoteSampling.attempts[0].snapshot.depthEvidence.bids.no.levels,[['0.40','30000']]);
 assert.deepEqual(first.execution.quoteSampling.attempts[1].snapshot.depthEvidence,first.execution.depthEvidence);
 assert.equal(l.paperCompetition.accounts.find(a=>a.group==='large-ticket-only'&&a.strategy==='directional').decisionCounts.pending,1);
 assert.ok(active.principalCents+active.feeCents<=100000);
 assert.equal(Object.values(l.bankrollResearch500.windows)[0].entries.directional.quantity,1);
 const bad=structuredClone(group());
 bad.accounts.directional.cashCents++;
 assert.throws(()=>verifyPaperBalances([{key:'fixture',bank:bad}]),/cashCents does not reconcile/);
 for(const name of ['directional','moderate','conservative']){
  const wrong=structuredClone(group());
  wrong.accounts[name].contracts++;
  assert.throws(()=>verifyPaperBalances([{key:'fixture',bank:wrong}]),/contracts does not reconcile/);
  delete wrong.accounts[name].contracts;
  assert.throws(()=>verifyPaperBalances([{key:'fixture',bank:wrong}]),/contracts does not reconcile/);
 }
 l=run(base+1210,'paused');
 assert.equal(l.lastPaperGate.reason,'remote_paper_pause');
 const firstAfter=Object.values(group().windows)[0];
 assert.equal(firstAfter.outcome,'yes');
 assert.equal(firstAfter.entries.directional.state,'settled');
 assert.equal(group().summary.accounts.directional.settledAfterFeesCents,firstAfter.entries.directional.netCents);
 assert.equal(group().summary.accounts.directional.pendingFeesCents,0);
 assert.equal(l.summary.latest96SettledScoring.evaluated,1);
 assert.ok(Object.values(group().windows)[1].entries.directional.reason.includes('pause'));
 l=run(base+2110,'error');
 assert.equal(l.lastPaperGate.reason,'paper_control_unverified');
 assert.equal(Object.values(group().windows)[2].entries.directional.state,'no_fill');
 l=run(base+3010,'open');
 assert.equal(l.lastPaperGate.reason,'remote_enabled');
 assert.equal(Object.values(group().windows)[3].entries.directional.state,'pending');
});

// Run the full timestamp, partial evidence, malformed-depth and identity retry suite in CI.
test('full depth and retry evidence regression suite',async()=>{
 assert.ok(await testRetryTimestamps()>=102);
});

// Audit persisted price provenance without changing historical records.
test('quote source provenance: regression cases and stored paper evidence',()=>{
 assert.ok(testQuoteSources()>=15);
 const ledger=JSON.parse(readFileSync(new URL('./research-status/live-paper.json',import.meta.url),'utf8'));
 assert.equal(ledger.paperOnly,true);
 const report=auditQuoteSources(ledger.bankrollResearch500Sized.windows);
 assert.ok(report.completeWithFields>0,'missing modern quote provenance');
 assert.deepEqual(report.errors,[]);
});
