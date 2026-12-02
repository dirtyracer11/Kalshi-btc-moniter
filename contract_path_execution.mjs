function pathExecutionEngine(){
 const source="actual Kalshi KXBTC15M settlements and historical quote candles";
 const ts=s=>Date.parse(s)/1000,clamp=p=>Math.max(.005,Math.min(.995,p)),logit=p=>Math.log(clamp(p)/(1-clamp(p))),sig=z=>1/(1+Math.exp(-z));
 const fee=p=>Math.ceil(7*p*(100-p)/10000), ask=(q,y)=>Math.ceil(100*(y?q.ask:1-q.bid)-1e-9);
 const configs={interaction:{signal:600,prev:660,old:720},extremity:{signal:600,prev:660,old:720}};
 function read(a,k){
  const c=configs[k],start=ts(a.requestedStart),end=ts(a.requestedEnd);
  if(!c||a.source!==source||!Array.isArray(a.records)||!Number.isInteger(start)||!Number.isInteger(end)||start%900||end%900||end<=start)throw Error("bad archive");
  const rows=[],seen=new Set(),tickers=new Set();let rejected=0;
  function price(v){const d=v?.close_dollars;if(d!=null&&/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(String(d)))return +d;if(d==null&&Number.isInteger(v?.close)&&v.close>=0&&v.close<=100)return v.close/100;throw Error("bad quote");}
  for(const rec of a.records){let r;try{const m=rec.market,t=ts(m.close_time);if(!m.ticker?.startsWith("KXBTC15M-")||rec.ticker!==m.ticker||!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true||!Number.isInteger(t)||t%900||!Number.isFinite(ts(m.open_time))||ts(m.open_time)>t-c.old)throw Error("bad market");
    function q(offset){const v=rec.candles.filter(x=>x.end_period_ts===t-offset);if(v.length!==1)throw Error("missing/duplicate quote");const bid=price(v[0].yes_bid),ask=price(v[0].yes_ask);if(bid>ask)throw Error("crossed quote");return {bid,ask,mid:(bid+ask)/2};}
    r={t,ticker:m.ticker,y:Number(m.result==="yes"),old:q(c.old),prev:q(c.prev),signal:q(c.signal),entry:q(c.signal-60)};
   }catch{rejected++;continue;}
   if(r.t<=start||r.t>end||seen.has(r.t)||tickers.has(r.ticker))throw Error("duplicate or out of range");
   seen.add(r.t);tickers.add(r.ticker);rows.push(r);
  }rows.sort((a,b)=>a.t-b.t);const expected=(end-start)/900;return {start,end,rows,quality:{expected,matched:rows.length,rejected,missing:expected-rows.length,coverage:rows.length/expected}};
 }
 const bucket=r=>Math.min(9,Math.floor(r.signal.mid*10));
 function key(r,kind){
 const change=r.signal.mid-r.prev.mid, prior=r.prev.mid-r.old.mid;
 if(kind==="path"){const d=x=>x<-.025?"down":x>.025?"up":"flat";return bucket(r)+":"+d(prior)+":"+d(change);}
 return bucket(r)+":"+(kind==="direction"?(change<-.025?"down":change>.025?"up":"flat"):(r.signal.ask-r.signal.bid>.025?"wide":"tight"));
 }
 function fit(rows,kind){const table={},parent={};for(const r of rows){const b=bucket(r),k=key(r,kind);for(const [obj,id] of [[table,k],[parent,b]]){const x=obj[id]??={n:0,residual:0};x.n++;x.residual+=r.y-clamp(r.signal.mid);}}return {kind,table,parent};}
 function predict(r,w){const b=w.parent[bucket(r)]??{n:0,residual:0},x=w.table[key(r,w.kind)]??{n:0,residual:0};const prior=b.residual/(b.n+50);return clamp(r.signal.mid+(x.residual+40*prior)/(x.n+40));}
 function conservative(r,w){
 const base=clamp(r.signal.mid),raw=predict(r,w),x=w.table[key(r,w.kind)]??{n:0};
 // Approximate uncertainty penalty, not a calibrated confidence interval.
 const penalty=.5/Math.sqrt(x.n+40);
 return clamp(base+Math.sign(raw-base)*Math.max(0,Math.abs(raw-base)-penalty));
 }
 function select(training,t){
 // Rank candidates on two earlier days of hypothetical execution, never the holdout.
 const cut=t-2*86400,fitRows=training.filter(r=>r.t<=cut-3600),validation=training.filter(r=>r.t>cut);
 if(fitRows.length<250||validation.length<175)return {kind:"market",validationRows:validation.length};
 const options=["direction","spread","path"].map(kind=>{
 const w=fit(fitRows,kind),m=simulate(validation,r=>predict(r,w),1,0),stress=simulate(validation,r=>predict(r,w),3,0);
 const positiveDays=Object.values(m.daily).filter(d=>d.netCents>0).length;
 return {kind,filled:m.filled,afterFeesUsd:m.afterFeesUsd,stressAfterFeesUsd:stress.afterFeesUsd,positiveDays};
 });
 const best=options.filter(o=>o.filled>=8&&o.afterFeesUsd>0&&o.stressAfterFeesUsd>0&&o.positiveDays>=2).sort((a,b)=>b.stressAfterFeesUsd-a.stressAfterFeesUsd)[0];
 return {kind:best?.kind??"market",validationRows:validation.length,lastInnerTrain:fitRows.at(-1).t,scores:options};
 }
 function simulate(rows,fn,slip,overhead){let submitted=0,filled=0,wins=0,fees=0,net=0,peak=0,dd=0,brier=0,marketBrier=0;const daily={};for(const r of rows){const {y,entry,...known}=r,p=fn(known);brier+=(p-y)**2;marketBrier+=(clamp(r.signal.mid)-y)**2;const day=new Date((r.t-1)*1000).toISOString().slice(0,10),d=daily[day]??={evaluated:0,submitted:0,filled:0,wins:0,feesCents:0,netCents:0,brierSum:0,marketBrierSum:0};d.evaluated++;d.brierSum+=(p-y)**2;d.marketBrierSum+=(clamp(r.signal.mid)-y)**2;
 const choices=[0,1].map(s=>{const limit=ask(r.signal,s)+1;return {s,limit,edge:(s?p:1-p)-(limit+fee(limit))/100};}).filter(x=>x.limit>0&&x.limit<100&&x.edge>=.03).sort((a,b)=>b.edge-a.edge);if(!choices.length)continue;submitted++;d.submitted++;const {s,limit}=choices[0];if(ask(entry,s)+slip>limit)continue;const f=fee(limit),win=Number(s===y),gain=100*win-limit-f;filled++;wins+=win;fees+=f;net+=gain;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);d.filled++;d.wins+=win;d.feesCents+=f;d.netCents+=gain;}
 return {evaluated:rows.length,submitted,filled,wins,losses:filled-wins,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,drawdownUsd:dd/100,brier:brier/rows.length,marketBrier:marketBrier/rows.length,daily};}
 function rolling(archives,kind,monthly=27){
 if(!["path","execution-selection"].includes(kind)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid config");
 const parsed=archives.map(a=>read(a,"interaction")).sort((a,b)=>a.start-b.start);
 for(let i=0;i<parsed.length;i++)if(parsed[i].quality.coverage<.95||i&&parsed[i-1].end>parsed[i].start)throw Error("archive quality or overlap");
 const all=parsed.flatMap(a=>a.rows),start=parsed[0].start,end=parsed.at(-1).end,predictions=new Map(),eligible=[],windows=[];
 for(let t=Math.ceil((start+5*86400)/86400)*86400;t+86400<=end;t+=86400){
 const training=all.filter(r=>r.t>t-5*86400&&r.t<=t-3600),hold=all.filter(r=>r.t>t&&r.t<=t+86400);
 if(training.length<.95*(5*96-4)||hold.length<92)continue;
 const selection=kind==="execution-selection"?select(training,t):{kind:"path"},w=selection.kind==="market"?null:fit(training,selection.kind);
 for(const r of hold){if(predictions.has(r.t))throw Error("overlapping holdouts");predictions.set(r.t,w?(kind==="path"?conservative(r,w):predict(r,w)):clamp(r.signal.mid));eligible.push(r);}
 windows.push({start:new Date(t*1000).toISOString(),trainingRows:training.length,lastTrain:training.at(-1).t,holdoutRows:hold.length,selection,weights:w});
 }
 if(!eligible.length)throw Error("no eligible holdouts");
 const overhead=monthly*12*windows.length/365.2425,results={};
 for(const [name,fn] of Object.entries({market:r=>clamp(r.signal.mid),model:r=>predictions.get(r.t)})){results[name]={};for(const slip of [1,3])results[name][slip]=simulate(eligible,fn,slip,overhead);}
 return {paperOnly:true,source,exploratory:true,profitabilityVerified:false,kind,trainingDays:5,embargoSeconds:3600,eligibleDays:windows.length,evaluated:eligible.length,expected:96*windows.length,missing:96*windows.length-eligible.length,windows,results,noTradeAfterOverheadUsd:-overhead,limitations:["Reused dates, exploratory only; frozen model untouched","Three-candle path-conditioned residual shrinkage or execution-P&L-gated nested selection; actual quotes and settlements; no depth guarantee","One contract per simulated fill; next-minute ask plus slippage must fit signal limit; fees assumed"]};
 }
 function tests(){
 let n=0;const ok=v=>{if(!v)throw Error("test "+(n+1));n++;};
 const start=1800057600,iso=t=>new Date(t*1000).toISOString();
 const a={source,requestedStart:iso(start),requestedEnd:iso(start+8*86400),records:Array.from({length:768},(_,i)=>{const t=start+(i+1)*900,ticker="KXBTC15M-"+t;return {ticker,market:{ticker,open_time:iso(t-900),close_time:iso(t),status:"finalized",result:"yes"},candles:[720,660,600,540].map(end_period_ts=>({end_period_ts:t-end_period_ts,yes_bid:{close:49},yes_ask:{close:51}}))};})};
 const x=rolling([a],"path"),y=rolling([a],"execution-selection");ok(x.evaluated===y.evaluated);ok(x.evaluated>=192);ok(x.windows.every(w=>w.lastTrain<=Date.parse(w.start)/1000-3600));ok(x.results.model[1].wins===x.evaluated);ok(x.results.model[3].filled===0);ok(x.results.market[1].filled===0);ok(x.missing===0);ok(x.results.model[1].brier<x.results.market[1].brier);ok(x.results.model[1].afterOverheadUsd===x.results.model[1].afterFeesUsd-x.results.model[1].operatingCostUsd);
 const cut=Date.parse(x.windows.at(-1).start)/1000,b={...a,records:a.records.map(r=>Date.parse(r.market.close_time)/1000>cut?{...r,market:{...r.market,result:"no"}}:r)},z=rolling([b],"path");
 ok(JSON.stringify(z.windows)===JSON.stringify(x.windows));ok(z.results.model[1].losses===96);
 let rejected=false;try{rolling([a,a],"path")}catch{rejected=true;}ok(rejected);
 const rows=read(a,"interaction").rows;ok(key(rows[0],"direction")!==key(rows[0],"spread"));ok(predict(rows[0],fit([],"spread"))===.5);ok(y.windows.every(w=>w.selection.kind==="market"&&w.selection.lastInnerTrain<=Date.parse(w.start)/1000-176400));ok(conservative(rows[0],fit([],"direction"))===.5);ok(y.results.model[1].filled===0);ok(key({...rows[0],old:{mid:.4},prev:{mid:.6}},"path")!==key(rows[0],"path"));return n;
 }
 return {rolling,tests};
}
import {readFileSync,writeFileSync} from 'node:fs';
const e=pathExecutionEngine(),[mode,kind,out,...paths]=process.argv.slice(2),load=p=>JSON.parse(readFileSync(p,'utf8'));
if(mode==='test')console.log(JSON.stringify({assertionsPassed:e.tests()}));
else if(mode==='report'){const r=e.rolling(paths.map(load),kind,Number(load('operating_costs.json').total));writeFileSync(out,JSON.stringify(r,null,2)+'\n');console.log(JSON.stringify({...r,windows:r.windows.length,results:Object.fromEntries(Object.entries(r.results).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,m])=>[s,{...m,daily:undefined}]))]))}));}
else throw Error('test or report KIND OUT ARCHIVE...');
