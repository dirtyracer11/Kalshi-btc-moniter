function selectMarkets(primary,fallback,at){
 const out=new Map();
 for(const m of [...primary,...fallback]){
  const close=Date.parse(m.close_time)/1000;
  if(!m.ticker?.startsWith("KXBTC15M-")||!Number.isSafeInteger(close)||close%900||m.is_provisional===true)continue;
  if(close<=at||close>at+1800||!["active","open"].includes(m.status))continue;
  out.set(m.ticker,m);
 }
 return [...out.values()].sort((a,b)=>Date.parse(a.close_time)-Date.parse(b.close_time));
}

function coverage(start,at,decisions,observations){
 const earliest=Math.ceil((start+600)/900)*900,latest=Math.floor((at+360)/900)*900;
 const evaluated=new Set(Object.values(observations).filter(o=>Number.isSafeInteger(o.close)).map(o=>o.close));
 const attempted=new Set(Object.values(decisions).filter(d=>Number.isSafeInteger(d.close)&&["data_error","missing_spot_data","evaluating"].includes(d.state)).map(d=>d.close));
 let elapsed=0,missed=0,failed=0;
 for(let t=earliest;t<=latest;t+=900){elapsed++;if(!evaluated.has(t)){missed++;if(attempted.has(t))failed++;}}
 return {elapsedEligibleWindows:elapsed,unobservedOrMissedWindows:missed,failedEvaluationWindows:failed,neverEvaluatedWindows:missed-failed};
}

function selftest(){
 let n=0; const ok=(v)=>{if(!v)throw Error("live diagnostic test "+n);n++};
 const t=1800000000,m=(id,d,status="active")=>({ticker:"KXBTC15M-"+id,close_time:new Date((t+d)*1000).toISOString(),status});
 ok(selectMarkets([m("stale",0,"closed")],[m("valid",900)],t).length===1);
 ok(selectMarkets([m("one",900)],[m("one",900),m("too-late",2700)],t).length===1);
 ok(selectMarkets([m("closed",900,"closed")],[],t).length===0);
 ok(selectMarkets([{...m("provisional",900),is_provisional:true}],[],t).length===0);
 ok(selectMarkets([m("misaligned",901)],[],t).length===0);
 const a=coverage(t,t+2700,{"bad":{close:t+1800,state:"data_error"}},{"done":{close:t+900}});
 ok(a.elapsedEligibleWindows===3&&a.unobservedOrMissedWindows===2&&a.failedEvaluationWindows===1&&a.neverEvaluatedWindows===1);
 ok(coverage(t,t+100,{},{}).elapsedEligibleWindows===0);
 return n;
}

export {selectMarkets,coverage,selftest};
if(process.argv.includes('--test'))console.log(JSON.stringify({liveDiagnosticAssertionsPassed:selftest()}));

function expectedTicker(close){
 if(!Number.isSafeInteger(close)||close%900)throw Error('unaligned close');
 const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'2-digit',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 const x=Object.fromEntries(fmt.formatToParts(new Date(close*1000)).map(z=>[z.type,z.value]));
 return `KXBTC15M-${x.year}${x.month.toUpperCase()}${x.day}${x.hour}${x.minute}-${x.minute}`;
}

function predictionCoverage(start,at,decisions,observations){
 const windows=[];const byClose=new Map();
 for(const [ticker,o] of Object.entries(observations)){if(!byClose.has(o.close))byClose.set(o.close,[]);byClose.get(o.close).push({ticker,...o});}
 for(let close=Math.ceil((start+600)/900)*900;close<=Math.floor(at/900)*900;close+=900){
  const ticker=expectedTicker(close), d=decisions[ticker], candidates=byClose.get(close)??[];
  const valid=candidates.filter(o=>Number.isSafeInteger(o.observedAt)&&o.observedAt>=close-600&&o.observedAt<close&&[o.p,o.marketProbability].every(p=>Number.isFinite(p)&&p>=0&&p<=1));
  const o=valid.find(o=>o.ticker===ticker)??valid[0];
  const cause=o?null:candidates.length?'invalid_prediction_timestamp_or_probability':d?d.state:'not_discovered_or_no_scan_record';
  windows.push({ticker,close,signal:close-600,state:o?'predicted':'missed',cause,actualTicker:o?.ticker??null,observedAt:o?.observedAt??null,late:o?o.observedAt>close-360:false,duplicates:Math.max(0,valid.length-1)});
 }
 const rolling=windows.filter(w=>w.close>at-86400);
 const rolling24h={expected:rolling.length,predicted:rolling.filter(w=>w.state==='predicted').length,missed:rolling.filter(w=>w.state==='missed').length,missedTickers:rolling.filter(w=>w.state==='missed').map(w=>w.ticker),latePredictions:rolling.filter(w=>w.late).length};
 return {rolling24h,start,asOf:at,expected:windows.length,predicted:windows.filter(w=>w.state==='predicted').length,missed:windows.filter(w=>w.state==='missed').length,latePredictions:windows.filter(w=>w.late).length,causes:windows.filter(w=>w.cause).reduce((a,w)=>(a[w.cause]=(a[w.cause]??0)+1,a),{}),windows};
}

function coverageTest(){let n=0;const ok=x=>{if(!x)throw Error('coverage test '+(n+1));n++};const t=1796274000;ok(expectedTicker(t)==='KXBTC15M-26DEC030000-00');ok(expectedTicker(t-900)==='KXBTC15M-26DEC022345-45');const o={close:t,observedAt:t-100,p:.6,marketProbability:.5};const a=predictionCoverage(t-1500,t,{[expectedTicker(t-900)]:{state:'missed_entry_window'}},{[expectedTicker(t)]:o});ok(a.expected===2&&a.predicted===1&&a.missed===1);ok(a.latePredictions===1&&a.causes.missed_entry_window===1);ok(predictionCoverage(t-600,t-1,{},{}).expected===0);ok(predictionCoverage(t-600,t,{}, {[expectedTicker(t)]:{...o,observedAt:t}}).missed===1);ok(predictionCoverage(t-600,t,{},{}).causes.not_discovered_or_no_scan_record===1);const b=predictionCoverage(t-86400-600,t,{},{});ok(b.rolling24h.expected===96&&b.rolling24h.missed===96);ok(b.rolling24h.missedTickers.length===96&&new Set(b.rolling24h.missedTickers).size===96);ok(a.rolling24h.predicted===1&&a.rolling24h.latePredictions===1);return n;}
export {expectedTicker,predictionCoverage,coverageTest};
if(process.argv.includes('--test'))console.log(JSON.stringify({predictionCoverageAssertionsPassed:coverageTest()}));
