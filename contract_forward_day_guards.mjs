function symmetryEngine(){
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
 function key(r,kind){const change=r.signal.mid-r.prev.mid;return bucket(r)+":"+(kind==="direction"?(change<-.025?"down":change>.025?"up":"flat"):(r.signal.ask-r.signal.bid>.025?"wide":"tight"));}
 function fit(rows,kind){const table={},parent={};for(const r of rows){const b=bucket(r),k=key(r,kind);for(const [obj,id] of [[table,k],[parent,b]]){const x=obj[id]??={n:0,residual:0,squares:0};const residual=r.y-clamp(r.signal.mid);x.n++;x.residual+=residual;x.squares+=residual*residual;}}return {kind,table,parent};}
 function predict(r,w){const b=w.parent[bucket(r)]??{n:0,residual:0},x=w.table[key(r,w.kind)]??{n:0,residual:0};const prior=b.residual/(b.n+50);return clamp(r.signal.mid+(x.residual+40*prior)/(x.n+40));}
 function conservative(r,w){
 const base=clamp(r.signal.mid),raw=predict(r,w),x=w.table[key(r,w.kind)]??{n:0};
 // Approximate uncertainty penalty, not a calibrated confidence interval.
 const penalty=.5/Math.sqrt(x.n/2+40);
 return clamp(base+Math.sign(raw-base)*Math.max(0,Math.abs(raw-base)-penalty));
 }
 // Estimate daily residual shifts using only the pre-embargo training period.
 function dayStats(rows){const groups={};for(const r of rows){const k=key(r,"direction"),day=new Date((r.t-1)*1000).toISOString().slice(0,10),g=(groups[k]??={})[day]??={n:0,sum:0};g.n++;g.sum+=r.y-clamp(r.signal.mid);}return groups;}
 function dayGuard(r,w,kind){const base=clamp(r.signal.mid),raw=predict(r,w),daily=Object.values(w.days[key(r,"direction")]??{}).filter(d=>d.n>=3).map(d=>d.sum/(d.n+10));if(daily.length<3)return base;
 const mean=daily.reduce((a,b)=>a+b,0)/daily.length,sorted=[...daily].sort((a,b)=>a-b),mid=Math.floor(sorted.length/2),median=sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
 if(kind==="day-stability"){const se=Math.sqrt(daily.reduce((a,b)=>a+(b-mean)**2,0)/(daily.length-1)/daily.length);return clamp(base+Math.sign(raw-base)*Math.max(0,Math.min(Math.abs(raw-base),Math.sign(raw-base)*mean-1.28*se)));}
 const agreeing=daily.filter(v=>Math.sign(v)===Math.sign(raw-base)).length;if(agreeing<Math.ceil(.8*daily.length)||Math.sign(median)!==Math.sign(raw-base))return base;
 return clamp(base+Math.sign(median)*Math.min(Math.abs(median),Math.abs(raw-base)));}
 function mirror(r){const q=v=>({bid:1-v.ask,ask:1-v.bid,mid:1-v.mid});return {...r,y:1-r.y,old:q(r.old),prev:q(r.prev),signal:q(r.signal),entry:q(r.entry)};}
 function symmetric(r,w){return clamp((conservative(r,w)+1-conservative(mirror(r),w))/2);}
 function varianceAware(r,w){const base=clamp(r.signal.mid),raw=predict(r,w),x=w.table[key(r,w.kind)]??{n:0,squares:0,residual:0};const v=Math.max(.01,(x.squares+10)/(x.n+40)-(x.residual/(x.n+40))**2);const penalty=1.28*Math.sqrt(v/(x.n+40));return clamp(base+Math.sign(raw-base)*Math.max(0,Math.abs(raw-base)-penalty));}
 function select(training,t){
 const cut=t-86400,fitRows=training.filter(r=>r.t<=cut-3600),validation=training.filter(r=>r.t>cut);
 if(fitRows.length<350||validation.length<85)return {kind:"market",validationRows:validation.length};
 const options=["market","direction","spread"].map(kind=>{
 const w=kind==="market"?null:fit(fitRows,kind);
 const score=validation.reduce((sum,r)=>sum+((w?predict(r,w):clamp(r.signal.mid))-r.y)**2,0)/validation.length;
 return {kind,score};
 });
 const base=options[0].score,best=options.slice(1).sort((a,b)=>a.score-b.score)[0];
 return {kind:best.score<base-.001?best.kind:"market",validationRows:validation.length,lastInnerTrain:fitRows.at(-1).t,scores:options};
 }
 function simulate(rows,fn,slip,overhead){let submitted=0,filled=0,wins=0,fees=0,net=0,peak=0,dd=0,brier=0,marketBrier=0;const daily={};for(const r of rows){const {y,entry,...known}=r,p=fn(known);brier+=(p-y)**2;marketBrier+=(clamp(r.signal.mid)-y)**2;const day=new Date((r.t-1)*1000).toISOString().slice(0,10),d=daily[day]??={evaluated:0,submitted:0,filled:0,wins:0,feesCents:0,netCents:0,brierSum:0,marketBrierSum:0};d.evaluated++;d.brierSum+=(p-y)**2;d.marketBrierSum+=(clamp(r.signal.mid)-y)**2;
 const choices=[0,1].map(s=>{const limit=ask(r.signal,s)+1;return {s,limit,edge:(s?p:1-p)-(limit+fee(limit))/100};}).filter(x=>x.limit>0&&x.limit<100&&x.edge>=.03).sort((a,b)=>b.edge-a.edge);if(!choices.length)continue;submitted++;d.submitted++;const {s,limit}=choices[0];if(ask(entry,s)+slip>limit)continue;const f=fee(limit),win=Number(s===y),gain=100*win-limit-f;filled++;wins+=win;fees+=f;net+=gain;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);d.filled++;d.wins+=win;d.feesCents+=f;d.netCents+=gain;}
 return {evaluated:rows.length,submitted,filled,wins,losses:filled-wins,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,drawdownUsd:dd/100,brier:brier/rows.length,marketBrier:marketBrier/rows.length,daily};}
 function rolling(archives,kind,monthly=27){
 if(!["day-stability","median-consensus"].includes(kind)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid config");
 const parsed=archives.map(a=>read(a,"interaction")).sort((a,b)=>a.start-b.start);
 for(let i=0;i<parsed.length;i++)if(parsed[i].quality.coverage<.95||i&&parsed[i-1].end>parsed[i].start)throw Error("archive quality or overlap");
 const all=parsed.flatMap(a=>a.rows),start=parsed[0].start,end=parsed.at(-1).end,predictions=new Map(),eligible=[],windows=[];
 for(let t=Math.ceil((start+5*86400)/86400)*86400;t+86400<=end;t+=86400){
 const training=all.filter(r=>r.t>t-5*86400&&r.t<=t-3600),hold=all.filter(r=>r.t>t&&r.t<=t+86400);
 if(training.length<.95*(5*96-4)||hold.length<92)continue;
 const selection={kind:"direction"},w=fit(training,"direction");w.days=dayStats(training);
 for(const r of hold){if(predictions.has(r.t))throw Error("overlapping holdouts");predictions.set(r.t,dayGuard(r,w,kind));eligible.push(r);}
 windows.push({start:new Date(t*1000).toISOString(),trainingRows:training.length,lastTrain:training.at(-1).t,holdoutRows:hold.length,selection,weights:w});
 }
 if(!eligible.length)throw Error("no eligible holdouts");
 const overhead=monthly*12*windows.length/365.2425,results={};
 for(const [name,fn] of Object.entries({market:r=>clamp(r.signal.mid),model:r=>predictions.get(r.t)})){results[name]={};for(const slip of [1,3])results[name][slip]=simulate(eligible,fn,slip,overhead);}
 return {paperOnly:true,source,exploratory:true,profitabilityVerified:false,kind,trainingDays:5,embargoSeconds:3600,eligibleDays:windows.length,evaluated:eligible.length,expected:96*windows.length,missing:96*windows.length-eligible.length,windows,results,noTradeAfterOverheadUsd:-overhead,limitations:["Reused dates, exploratory only; frozen model untouched","Day-block standard-error guard or median daily consensus residual guard; actual quotes and settlements; no depth guarantee","One contract per simulated fill; next-minute ask plus slippage must fit signal limit; fees assumed; daily residual groups are not independent future observations"]};
 }
 function forward(archive,prior,kind,monthly=27){
 if(!["day-stability","median-consensus","variance-aware"].includes(kind)||!prior.paperOnly||prior.kind!=="day-stability"||!Number.isFinite(monthly)||monthly<0)throw Error("bad frozen input");
 const parsed=read(archive,"interaction"),last=prior.windows.at(-1),w=last.weights;
 if(parsed.quality.coverage<.95||last.lastTrain>parsed.start-3600||Date.parse(last.start)/1000+86400>parsed.start||w.kind!=="direction"||!w.days)throw Error("coverage or chronology failure");
 const prediction=r=>kind==="variance-aware"?varianceAware(r,w):dayGuard(r,w,kind);
 const overhead=monthly*12*(parsed.end-parsed.start)/86400/365.2425,results={};
 for(const [name,fn] of Object.entries({market:r=>clamp(r.signal.mid),model:prediction})){results[name]={};for(const slip of [1,3])results[name][slip]=simulate(parsed.rows,fn,slip,overhead);}
 return {paperOnly:true,kind,source,profitabilityVerified:false,exploratory:true,frozenTrainingThrough:new Date(last.lastTrain*1000).toISOString(),frozenTrainingWindow:last.start,validationStart:archive.requestedStart,validationEnd:archive.requestedEnd,quality:parsed.quality,results,limitations:["Weights fixed from October report before evaluating later archive; no refitting","Later dates partially examined by other models; not pristine prospective validation","One hypothetical contract per fill; assumed fees; no depth guarantee"]};
 }
 function tests(){
 let n=0;const ok=v=>{if(!v)throw Error("assertion "+(n+1));n++;};
 const start=1800057600,iso=t=>new Date(t*1000).toISOString();
 const a={source,requestedStart:iso(start),requestedEnd:iso(start+8*86400),records:Array.from({length:768},(_,i)=>{const t=start+(i+1)*900,ticker="KXBTC15M-"+t;return {ticker,market:{ticker,open_time:iso(t-900),close_time:iso(t),status:"finalized",result:i%3?"yes":"no"},candles:[720,660,600,540].map((off,j)=>({end_period_ts:t-off,yes_bid:{close:35+j*2},yes_ask:{close:37+j*2}}))};})};
 const x=rolling([a],"day-stability"),y=rolling([a],"median-consensus");ok(x.evaluated===y.evaluated);ok(x.evaluated>=192);ok(x.missing===0);ok(x.windows.every(w=>w.lastTrain<=Date.parse(w.start)/1000-3600));
 for(const z of [x,y]){ok(z.results.model[3].filled<=z.results.model[1].filled);ok(z.results.model[1].afterOverheadUsd===z.results.model[1].afterFeesUsd-z.results.model[1].operatingCostUsd);ok(z.results.model[1].wins+z.results.model[1].losses===z.results.model[1].filled);}
 const rows=read(a,"interaction").rows,r=rows[0],w=fit(rows.flatMap(r=>[r,mirror(r)]),"direction");ok(Math.abs(symmetric(r,w)+symmetric(mirror(r),w)-1)<1e-10);ok(varianceAware(r,fit([],"direction"))===clamp(r.signal.mid));
 const cut=Date.parse(x.windows.at(-1).start)/1000,b={...a,records:a.records.map(r=>Date.parse(r.market.close_time)/1000>cut?{...r,market:{...r.market,result:r.market.result==="yes"?"no":"yes"}}:r)};ok(JSON.stringify(rolling([b],"day-stability").windows)===JSON.stringify(x.windows));ok(JSON.stringify(rolling([b],"median-consensus").windows)===JSON.stringify(y.windows));
 ok(dayGuard(r,{...fit([],"direction"),days:{}},"day-stability")===clamp(r.signal.mid));ok(dayGuard(r,{...fit([],"direction"),days:{}},"median-consensus")===clamp(r.signal.mid));let rejected=false;try{rolling([a,a],"day-stability")}catch{rejected=true;}ok(rejected);
 const shift=9*86400,fa={...a,requestedStart:iso(start+shift),requestedEnd:iso(start+shift+8*86400),records:a.records.map(z=>({...z,ticker:z.ticker+"-f",market:{...z.market,ticker:z.ticker+"-f",open_time:iso(ts(z.market.open_time)+shift),close_time:iso(ts(z.market.close_time)+shift)},candles:z.candles.map(q=>({...q,end_period_ts:q.end_period_ts+shift}))}))};
 for(const k of ["median-consensus","variance-aware"]){const v=forward(fa,x,k);ok(v.quality.matched===768);ok(v.results.model[1].wins+v.results.model[1].losses===v.results.model[1].filled);ok(v.results.model[3].filled<=v.results.model[1].filled);}
 let overlap=false;try{forward(a,x,"median-consensus")}catch{overlap=true;}ok(overlap);return n;
 }
 return {rolling,tests,forward};
}
import {readFileSync,writeFileSync} from 'node:fs';
const e=symmetryEngine(),[mode,kind,out,...paths]=process.argv.slice(2),load=p=>JSON.parse(readFileSync(p,'utf8'));
if(mode==='test')console.log(JSON.stringify({assertionsPassed:e.tests()}));
else if(mode==='report'){const r=e.rolling(paths.map(load),kind,Number(load('operating_costs.json').total));writeFileSync(out,JSON.stringify(r,null,2)+'\n');console.log(JSON.stringify({...r,windows:r.windows.length,results:Object.fromEntries(Object.entries(r.results).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,m])=>[s,{...m,daily:undefined}]))]))}));}
else if(mode==='forward'){const r=e.forward(load(paths[0]),load(paths[1]),kind,Number(load('operating_costs.json').total));writeFileSync(out,JSON.stringify(r,null,2)+'\n');console.log(JSON.stringify({kind,quality:r.quality,results:Object.fromEntries(Object.entries(r.results).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,m])=>[s,{...m,daily:undefined}]))]))}));}
else throw Error('test or forward KIND OUT ARCHIVE PRIOR');
