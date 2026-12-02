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
