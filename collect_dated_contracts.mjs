// Paper-only dated historical collection; never accesses orders or credentials.
async function collect(get,start,end){
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%900||end%900||end<=start||end-start>31*86400)throw Error("Invalid aligned range (max 31 days)");
  const series="KXBTC15M", records=[],errors=[], markets=new Map(), cursors=new Set();
  const cutoff=await get("/historical/cutoff",{});
  const cut=Date.parse(cutoff.market_settled_ts)/1000;
  if(!Number.isFinite(cut)||start<cut)throw Error("Requested range may contain archived markets; use a recent-only range");
  let cursor="",pages=0;
  do{
    const page=await get("/markets",{series_ticker:series,min_close_ts:start,max_close_ts:end+1,limit:1000,...(cursor?{cursor}:{})});
    if(!Array.isArray(page.markets))throw Error("Missing market list");
    for(const m of page.markets){
      const t=Date.parse(m.close_time)/1000;
      if(!m.ticker?.startsWith(series+"-")||!Number.isInteger(t))throw Error("Invalid market metadata");
      if(t<=start||t>end||t%900||!["finalized","settled"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true)continue;
      const old=markets.get(m.ticker);
      if(old&&(old.close_time!==m.close_time||old.result!==m.result))throw Error("Conflicting duplicate");
      markets.set(m.ticker,m);
    }
    cursor=page.cursor||"";
    if(++pages>100||cursor&&cursors.has(cursor))throw Error("Pagination did not finish");
    cursors.add(cursor);
  }while(cursor);
  const sorted=[...markets.values()].sort((a,b)=>Date.parse(a.close_time)-Date.parse(b.close_time));
  const seen=new Set();
  for(const m of sorted){
    const t=Date.parse(m.close_time)/1000;
    if(seen.has(t))throw Error("Duplicate close time");
    seen.add(t);
    try{
      const candles=(await get("/series/"+series+"/markets/"+encodeURIComponent(m.ticker)+"/candlesticks",{start_ts:t-780,end_ts:t-540,period_interval:1})).candlesticks;
      if(!Array.isArray(candles)||![t-720,t-600,t-540].every(stamp=>candles.filter(c=>c.end_period_ts===stamp).length===1))throw Error("Required candles missing or duplicate");
      records.push({ticker:m.ticker,market:m,candles});
    }catch(e){errors.push({ticker:m.ticker,error:String(e)});}
  }
  return {source:"actual Kalshi KXBTC15M settlements and historical quote candles",requestedStart:new Date(start*1000).toISOString(),requestedEnd:new Date(end*1000).toISOString(),expectedWindows:(end-start)/900,listedSettled:sorted.length,downloaded:records.length,pages,records,errors,profitabilityVerified:false};
}
async function tests(){
 const start=1800000000,end=start+3600;
 const m=(i)=>({ticker:"KXBTC15M-test-"+i,status:"finalized",result:"yes",close_time:new Date((start+i*900)*1000).toISOString()});
 const mock=async(path,p)=>{
   if(path==="/historical/cutoff")return {market_settled_ts:new Date((start-86400)*1000).toISOString()};
   if(path==="/markets"){
     if("status" in p)throw Error("Incompatible API status filter");
     return p.cursor?{markets:[m(2),m(3),m(4),m(5)],cursor:""}:{markets:[m(0),m(1),m(2),{...m(3),status:"open"}],cursor:"next"};
   }
   const t=p.end_ts+540;
   if(t===start+2700)return {candlesticks:[]};
   return {candlesticks:[t-720,t-600,t-540].map(end_period_ts=>({end_period_ts}))};
 };
 let n=0;
 function check(x){if(!x)throw Error("Assertion "+(n+1));n++;}
 const a=await collect(mock,start,end);
 check(a.pages===2);check(a.expectedWindows===4);check(a.listedSettled===4);check(a.downloaded===3);check(a.errors.length===1);check(a.records[0].ticker===m(1).ticker);check(a.records.at(-1).ticker===m(4).ticker);
 const rejects=async(fn)=>{try{await fn();return false;}catch{return true;}};
 check(await rejects(()=>collect(mock,start+1,end)));
 check(await rejects(()=>collect(async(path,p)=>path==="/markets"?{markets:[],cursor:"again"}:mock(path,p),start,end)));
 check(await rejects(()=>collect(async(path,p)=>path==="/historical/cutoff"?{market_settled_ts:new Date(end*1000).toISOString()}:mock(path,p),start,end)));
 check(await rejects(()=>collect(async(path,p)=>path==="/markets"?{markets:[m(1),{...m(1),result:"no"}]}:mock(path,p),start,end)));
 return n;
}
import {writeFileSync} from "node:fs";
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function get(path,params){
  const url=new URL("https://external-api.kalshi.com/trade-api/v2"+path);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  for(let i=0;i<5;i++){
    try{
      await pause(350);
      const r=await fetch(url,{method:"GET",signal:AbortSignal.timeout(15000)});
      if(r.ok)return await r.json();
      if(r.status!==429&&r.status<500)throw Object.assign(Error("HTTP "+r.status),{permanent:true});
      throw Error("HTTP "+r.status);
    }catch(e){if(e.permanent||i===4)throw e;await pause(1000*2**i);}
  }
}
const [mode,a,b,out]=process.argv.slice(2);
if(mode==="test")console.log(JSON.stringify({mockAssertionsPassed:await tests()}));
else if(mode==="collect"){
 const start=Date.parse(a)/1000,end=Date.parse(b)/1000;
 if(end>Date.now()/1000)throw Error("Future range");
 const archive=await collect(get,start,end);
 writeFileSync(out||"dated_contracts.json",JSON.stringify(archive,null,2)+"\n");
 const {records,...summary}=archive;console.log(JSON.stringify(summary,null,2));
 if(archive.downloaded<archive.expectedWindows*.95)process.exitCode=2;
}else throw Error("Usage: node collect_dated_contracts.mjs test | collect START END OUTPUT");
