import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
// The archive docs expose decimal-dollar OHLC values, not legacy integer cents.
function archiveQuotes(rows){
 if(!Array.isArray(rows))throw Error('invalid archived candles');
 return rows.map(row=>({...row,...Object.fromEntries(['yes_bid','yes_ask'].map(side=>{
  const x=row[side],v=x?.close_dollars??x?.close;
  return [side,{...x,close_dollars:typeof v==='string'&&/^(?:0(?:\.[0-9]+)?|1(?:\.0+)?)$/.test(v)?v:null,close:null}];
 }))}));
}
async function withArchive(primary,archive){
 try{return {value:await primary(),archived:false};}
 catch(e){if(e.status!==404)throw e;return {value:await archive(),archived:true};}
}
function historicalModel(){
 const clamp=p=>Math.max(.005,Math.min(.995,p));
 const price=(x,key)=>{const raw=x?.[key+'_dollars']??x?.[key];if(raw==null||String(raw).trim()==='')throw Error('missing quote');const v=x[key+'_dollars']!=null?Number(raw):Number(raw)/100;if(!Number.isFinite(v)||v<0||v>1)throw Error('bad quote');return v;};
 function reconstruct(close,cs,spot,model){
  const signal=close-600,last=signal-120;
  const quote=t=>{const a=cs.filter(v=>v.end_period_ts===t);if(a.length!==1)throw Error('missing or duplicate signal candle '+t);return {raw:a[0],bid:price(a[0].yes_bid,'close'),ask:price(a[0].yes_ask,'close')};};
  const prev=quote(close-720),cur=quote(signal);if(prev.bid>prev.ask||cur.bid>cur.ask)throw Error('crossed signal quote');
  const a=Array.from({length:61},(_,i)=>{const t=last-(60-i)*60,rows=spot.filter(c=>c[0]===t);if(rows.length!==1)throw Error('missing or duplicate spot minute '+t);const c=rows[0];if(c.length!==6||!c.every(Number.isFinite)||c[4]<=0||c[5]<0)throw Error('invalid spot candle '+t);return c;});
  const mid=(cur.bid+cur.ask)/2,ret=n=>Math.log(a[60][4]/a[60-n][4])*1000,recent=a.slice(-15),rv=Math.sqrt(recent.slice(1).reduce((s,c,i)=>s+Math.log(c[4]/recent[i][4])**2,0))*1000;
  const v=a.slice(-5).reduce((s,c)=>s+c[5],0),base=a.slice(0,-5).reduce((s,c)=>s+c[5],0)/56*5;
  const features=[100*(mid-(prev.bid+prev.ask)/2),100*(cur.ask-cur.bid),ret(3),ret(15),ret(60),rv,Math.log((v+1)/(base+1))];
  const z=[1,...features.map((v,j)=>Math.max(-5,Math.min(5,(v-model.mean[j])/model.sd[j])))],p=clamp(mid);
  const predicted=clamp(1/(1+Math.exp(-Math.log(p/(1-p))-model.w.reduce((s,v,j)=>s+v*z[j],0))));
  if(!Number.isFinite(predicted))throw Error('invalid model output');
  return {signal,p:predicted,marketProbability:mid,features,inputs:{quoteCandles:[prev.raw,cur.raw],spotCandles:a}};
 }
 function test(){
  let n=0;const ok=x=>{if(!x)throw Error('historical test '+(n+1));n++;};
  const t=1800000900,signal=t-600,last=signal-120;
  const cs=[{end_period_ts:t-720,yes_bid:{close:40},yes_ask:{close:42}},{end_period_ts:signal,yes_bid:{close:55},yes_ask:{close:57}}];
  const spot=Array.from({length:61},(_,i)=>[last-(60-i)*60,100+i,102+i,100+i,101+i,10+i]);
  const model={w:Array(8).fill(0),mean:Array(7).fill(0),sd:Array(7).fill(1)};
  const r=reconstruct(t,cs,spot,model);ok(Math.abs(r.p-.56)<1e-12);ok(r.inputs.spotCandles.length===61);ok(r.inputs.spotCandles.at(-1)[0]+60<signal);
  ok(reconstruct(t,[...cs,{...cs[1],end_period_ts:signal+60}],[...spot,[last+60,1,2,1,1,0]],model).p===r.p);
  const throws=f=>{try{f();return false}catch{return true}};
  ok(throws(()=>reconstruct(t,cs.slice(1),spot,model)));ok(throws(()=>reconstruct(t,[...cs,cs[0]],spot,model)));ok(throws(()=>reconstruct(t,cs,spot.slice(1),model)));ok(throws(()=>reconstruct(t,cs,[...spot,spot[0]],model)));
  ok(throws(()=>reconstruct(t,[cs[0],{...cs[1],yes_bid:{close:null}}],spot,model)));
  return n;
 }
 return {reconstruct,test};
}
const {reconstruct,test}=historicalModel();
let tests=test();
const normalized=archiveQuotes([{yes_bid:{close:'0.4700'},yes_ask:{close:'0.4900'}}])[0];
if(normalized.yes_bid.close_dollars!=='0.4700'||normalized.yes_bid.close!==null)throw Error('archived quote normalization');
const fallback=await withArchive(async()=>{throw Object.assign(Error('not found'),{status:404});},async()=>123);
if(!fallback.archived||fallback.value!==123)throw Error('archived fallback');
tests+=2;
if(process.argv.includes('--test')){console.log(JSON.stringify({historicalAssertionsPassed:tests}));process.exit(0);}
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const ledger=read('research-status/live-paper.json');
const original=read('research-status/midday-2026-12-04-1256.json').originalMissedWindows;
const bytes=readFileSync('contract_spot_research_2026-12-01.json');
const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
if(sha!=='9acbc6758ded8bc020579e1fc98fe6acc05c240e'||original.length!==32||new Set(original.map(x=>x.ticker)).size!==32)throw Error('original source pin mismatch');
const model=JSON.parse(bytes).models.quotePlusSpot;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let rateLimited=false;
async function get(base,path,params={}){
 const u=new URL(base+path);for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
 for(let i=0;i<2;i++){
  await wait(1500);
  if(rateLimited)throw Error('aborted after HTTP 429 to protect live sampling');
  try{
   const r=await fetch(u,{method:'GET',signal:AbortSignal.timeout(8000)});
   if(r.status===429){rateLimited=true;throw Error('HTTP 429; research halted, Retry-After='+r.headers.get('Retry-After'));}
   if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{permanent:r.status<500,status:r.status});
   return await r.json();
  }catch(e){if(rateLimited||e.permanent||i===1)throw e;await wait(1000*2**i);}
 }
}
const kal='https://external-api.kalshi.com/trade-api/v2',coin='https://api.exchange.coinbase.com';
const path='research-status/historical-missed-reconstruction.json';
const prior=existsSync(path)?read(path):null;
const priorRows=new Map(prior?.modelBlobSha===sha?prior.rows.map(row=>[row.ticker,row]):[]);
const rows=[];
for(const x of original){
 const close=Date.parse(x.close)/1000,signal=close-600,last=signal-120,iso=t=>new Date(t*1000).toISOString();
 const row={...x,signal,classification:'historical_reconstruction_only',retrievedAt:new Date().toISOString(),status:'unavailable',fill:null};
 if(ledger.observations[x.ticker]){row.reason='already present as live record; no duplicate reconstruction';rows.push(row);continue;}
 const old=priorRows.get(x.ticker);
 if(old?.status==='reconstructed'&&typeof old.correct==='boolean'&&old.fill===null){rows.push(old);continue;}
 let cs,spot;
 const pathTicker=encodeURIComponent(x.ticker);
 try{
  const params={start_ts:close-780,end_ts:signal,period_interval:1};
  const r=await withArchive(()=>get(kal,'/series/KXBTC15M/markets/'+pathTicker+'/candlesticks',params),
   ()=>get(kal,'/historical/markets/'+pathTicker+'/candlesticks',params));
  if(r.value.ticker!==x.ticker)throw Error('candle ticker mismatch');
  cs=r.archived?archiveQuotes(r.value.candlesticks):r.value.candlesticks;
  row.quoteSource=r.archived?'Kalshi historical archive':'Kalshi recent market candles';
  if(!Array.isArray(cs))throw Error('invalid historical quote response');
 }
 catch(e){row.quoteError=String(e);}
 try{spot=await get(coin,'/products/BTC-USD/candles',{granularity:60,start:iso(last-3600),end:iso(last+60)});if(!Array.isArray(spot))throw Error('invalid historical spot response');}
 catch(e){row.spotError=String(e);}
 if(!row.quoteError&&!row.spotError){try{Object.assign(row,reconstruct(close,cs,spot,model),{status:'reconstructed'});}catch(e){row.reason=String(e);}}
 if(row.status==='reconstructed'){
  try{const {value:{market:m}}=await withArchive(()=>get(kal,'/markets/'+pathTicker),()=>get(kal,'/historical/markets/'+pathTicker));if(m?.ticker!==x.ticker||!['settled','finalized'].includes(m.status)||!['yes','no'].includes(m.result)||m.is_provisional===true)throw Error('settlement not verified');row.outcome=m.result;row.correct=(row.p>=.5)===(m.result==='yes');}
  catch(e){row.outcomeError=String(e);}
 }
 rows.push(row.status!=='reconstructed'&&old?.status==='reconstructed'?old:row);
}
const reconstructed=rows.filter(r=>r.status==='reconstructed'),scored=reconstructed.filter(r=>typeof r.correct==='boolean');
const report={paperOnly:true,modelBlobSha:sha,generatedAt:new Date().toISOString(),originalWindows:32,reconstructed:reconstructed.length,unavailable:32-reconstructed.length,scored:scored.length,correct:scored.filter(r=>r.correct).length,rateLimited,tests,limitations:'Retrospective API candles, not proof of live availability. Only original pre-signal inputs used; no fills, no changes to live coverage or ledger. Missing evidence remains unavailable.',rows};
writeFileSync(path,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({...report,rows:undefined}));
