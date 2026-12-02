function interactionEngine(){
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
 const bound=x=>Math.max(-3,Math.min(3,x));
 function features(r,k){const v=10*(r.signal.mid-r.prev.mid),u=10*(r.prev.mid-r.old.mid);const level=2*r.signal.mid-1;return k==="interaction"?[1,bound(v*level),bound(u*level)]:[1,bound(level),bound(level*Math.abs(level))];}
 function predict(r,w,k){return clamp(sig(logit(r.signal.mid)+features(r,k).reduce((s,x,i)=>s+x*w[i],0)));}
 function fit(rows,k,halfLifeHours=Infinity){const w=[0,0,0],last=rows.at(-1).t,weights=rows.map(r=>2**(-(last-r.t)/(3600*halfLifeHours))),total=weights.reduce((a,b)=>a+b,0);for(let i=0;i<400;i++){const g=[0,0,0];for(let j=0;j<rows.length;j++){const r=rows[j],x=features(r,k),p=predict(r,w,k);x.forEach((v,h)=>g[h]+=weights[j]*(p-r.y)*v);}w.forEach((v,j)=>w[j]-=.2*(g[j]/total+.05*v));}return w;}
 function simulate(rows,fn,slip,overhead){let submitted=0,filled=0,wins=0,fees=0,net=0,peak=0,dd=0,brier=0,marketBrier=0;const daily={};for(const r of rows){const {y,entry,...known}=r,p=fn(known);brier+=(p-y)**2;marketBrier+=(clamp(r.signal.mid)-y)**2;const day=new Date((r.t-1)*1000).toISOString().slice(0,10),d=daily[day]??={evaluated:0,submitted:0,filled:0,wins:0,feesCents:0,netCents:0,brierSum:0,marketBrierSum:0};d.evaluated++;d.brierSum+=(p-y)**2;d.marketBrierSum+=(clamp(r.signal.mid)-y)**2;
 const choices=[0,1].map(s=>{const limit=ask(r.signal,s)+1;return {s,limit,edge:(s?p:1-p)-(limit+fee(limit))/100};}).filter(x=>x.limit>0&&x.limit<100&&x.edge>=.03).sort((a,b)=>b.edge-a.edge);if(!choices.length)continue;submitted++;d.submitted++;const {s,limit}=choices[0];if(ask(entry,s)+slip>limit)continue;const f=fee(limit),win=Number(s===y),gain=100*win-limit-f;filled++;wins+=win;fees+=f;net+=gain;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);d.filled++;d.wins+=win;d.feesCents+=f;d.netCents+=gain;}
 return {evaluated:rows.length,submitted,filled,wins,losses:filled-wins,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,drawdownUsd:dd/100,brier:brier/rows.length,marketBrier:marketBrier/rows.length,daily};}
 function evaluate(a,b,k,monthly=27){const train=read(a,k),hold=read(b,k);if(train.end>hold.start||[train,hold].some(x=>x.rows.length<100||x.quality.coverage<.95)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid split or quality");const training=train.rows.filter(r=>r.t<=train.end-3600);if(training.length<96)throw Error("insufficient training");const w=fit(training,k),overhead=monthly*12*(hold.end-hold.start)/86400/365.2425;const results={};for(const [name,fn] of Object.entries({market:r=>clamp(r.signal.mid),model:r=>predict(r,w,k)})){results[name]={};for(const s of [1,3])results[name][s]=simulate(hold.rows,fn,s,overhead);}return {source,paperOnly:true,exploratory:true,profitabilityVerified:false,experiment:k,signalSecondsBeforeClose:configs[k].signal,trainedThrough:new Date((train.end-3600)*1000).toISOString(),validationStart:b.requestedStart,validationEnd:b.requestedEnd,train:train.quality,holdout:hold.quality,trainingRows:training.length,weights:w,results,noTradeAfterOverheadUsd:-overhead,assumptions:["Actual historical quote candles and settlements; no spot proxies","One contract; signal ask plus 1c limit; next minute ask plus stress slippage must fit; full limit price charged","Assumed 7% quadratic fee rounded up; no historical depth or fill guarantee","Fixed regularization and threshold; interaction or nonlinear price-level features; previously examined dates; frozen spot model untouched"]};}

 function rolling(archives,halfLifeHours,monthly=27){
  const days=5;
  if(![12,48].includes(halfLifeHours)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid config");
  const parsed=archives.map(a=>read(a,"interaction")).sort((a,b)=>a.start-b.start);
  for(let i=0;i<parsed.length;i++){if(parsed[i].quality.coverage<.95||i&&parsed[i-1].end>parsed[i].start)throw Error("archive coverage or overlap");}
  const all=parsed.flatMap(a=>a.rows),start=parsed[0].start,end=parsed.at(-1).end;
  const predictions=new Map(),windows=[],eligible=[];
  for(let t=Math.ceil((start+5*86400)/86400)*86400;t+86400<=end;t+=86400){
   const training=all.filter(r=>r.t>t-days*86400&&r.t<=t-3600),hold=all.filter(r=>r.t>t&&r.t<=t+86400);
   const common=all.filter(r=>r.t>t-5*86400&&r.t<=t-3600);if(common.length<.95*(5*96-4)||training.length<.95*(days*96-4)||hold.length<92)continue;
   const w=fit(training,"interaction",halfLifeHours);for(const r of hold){if(predictions.has(r.t))throw Error("overlapping holdouts");predictions.set(r.t,predict(r,w,"interaction"));eligible.push(r);}
   windows.push({start:new Date(t*1000).toISOString(),trainingRows:training.length,holdoutRows:hold.length,lastTrain:training.at(-1).t,weights:w});
  }
  if(!eligible.length)throw Error("no eligible daily holdouts");
  const overhead=monthly*12*windows.length/365.2425,results={};
  for(const [name,fn] of Object.entries({market:r=>clamp(r.signal.mid),model:r=>predictions.get(r.t)})){results[name]={};for(const s of [1,3])results[name][s]=simulate(eligible,fn,s,overhead);}
  const daily=Object.values(results.model[1].daily),paired=daily.map(d=>(d.brierSum-d.marketBrierSum)/d.evaluated);
  let state=12589;const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/4294967296);
  const samples=[];for(let i=0;i<4000;i++){let b=0,n=0;for(let j=0;j<daily.length;j++){const d=daily[Math.floor(rand()*daily.length)];b+=d.brierSum-d.marketBrierSum;n+=d.evaluated;}samples.push(b/n);}samples.sort((a,b)=>a-b);
  return {paperOnly:true,source,exploratory:true,profitabilityVerified:false,trainingDays:days,halfLifeHours,embargoSeconds:3600,windows,eligibleDays:windows.length,evaluated:eligible.length,expected:windows.length*96,missing:windows.length*96-eligible.length,results,noTradeAfterOverheadUsd:-overhead,pairedDailyBrier:{days:daily.length,improved:paired.filter(x=>x<0).length,delta:results.model[1].brier-results.model[1].marketBrier,descriptiveBootstrap95:[samples[100],samples[3899]]},limitations:["Previously examined dates; no independent confirmation","Same five-day calendar eligibility rule; fixed exponential recency weights; only full covered days charged overhead","Daily resampling interval descriptive, not proof of an edge; temporal dependence may remain","Actual Kalshi quote candles and settlements, no depth guarantee; frozen model untouched"]};
 }
 function testRolling(){
  const start=1800057600; const iso=t=>new Date(t*1000).toISOString();
  const a={source,requestedStart:iso(start),requestedEnd:iso(start+8*86400),records:Array.from({length:768},(_,i)=>{const t=start+(i+1)*900,ticker="KXBTC15M-"+t;return {ticker,market:{ticker,open_time:iso(t-900),close_time:iso(t),status:"finalized",result:"yes"},candles:[720,660,600,540].map(end_period_ts=>({end_period_ts:t-end_period_ts,yes_bid:{close:49},yes_ask:{close:51}}))};})};
  let n=0;function ok(v){if(!v)throw Error("rolling test "+(n+1));n++;}
  const x=rolling([a],12),y=rolling([a],48);ok(x.evaluated===y.evaluated);ok(x.evaluated>=192);ok(x.windows.every(w=>w.lastTrain<=Date.parse(w.start)/1000-3600));ok(y.windows.every((w,i)=>w.trainingRows===x.windows[i].trainingRows));ok(x.results.model[1].filled===x.evaluated);ok(x.results.model[3].filled===0);ok(x.results.market[1].filled===0);ok(x.results.model[1].wins===x.evaluated);ok(x.missing===0);ok(x.pairedDailyBrier.delta<0);ok(x.pairedDailyBrier.descriptiveBootstrap95[1]<0);
  const last=x.windows.at(-1),cut=Date.parse(last.start)/1000;const b={...a,records:a.records.map(r=>Date.parse(r.market.close_time)/1000>cut?{...r,market:{...r.market,result:"no"}}:r)};const z=rolling([b],12);ok(JSON.stringify(z.windows)===JSON.stringify(x.windows));ok(z.results.model[1].losses===96);
  let rejected=false;try{rolling([a,a],12)}catch{rejected=true;}ok(rejected);const alternating=read(a,"interaction").rows.map((r,i)=>({...r,y:Number(i>=576)}));ok(fit(alternating,"interaction",12)[0]>fit(alternating,"interaction",48)[0]);return n;
 }
 return {rolling,testRolling};
}
import {readFileSync,writeFileSync} from 'node:fs';
const e=interactionEngine(),[mode,d,out,...paths]=process.argv.slice(2),load=p=>JSON.parse(readFileSync(p,'utf8'));
if(mode==='test')console.log(JSON.stringify({assertionsPassed:e.testRolling()}));
else if(mode==='report'){const r=e.rolling(paths.map(load),Number(d),Number(load('operating_costs.json').total));writeFileSync(out,JSON.stringify(r,null,2)+'\n');console.log(JSON.stringify({...r,windows:r.windows.length,results:Object.fromEntries(Object.entries(r.results).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,m])=>[s,{...m,daily:undefined}]))]))}));}
else throw Error('test or report HALF_LIFE_HOURS OUT ARCHIVE...');
