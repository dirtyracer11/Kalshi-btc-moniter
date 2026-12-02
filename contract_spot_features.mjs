// Paper-only research; no trading credentials or order endpoints.
function engine(){
const K="actual Kalshi KXBTC15M settlements and historical quote candles", S="Coinbase Exchange BTC-USD one-minute OHLCV (predictors only)";
const iso=t=>new Date(t*1000).toISOString(), stamp=s=>Date.parse(s)/1000, clamp=p=>Math.max(.005,Math.min(.995,p)), sigmoid=z=>1/(1+Math.exp(-Math.max(-30,Math.min(30,z))));
function spotIndex(rows){
 const m=new Map();
 for(const c of rows){
  if(!Array.isArray(c)||c.length!==6||!c.every(Number.isFinite)||!Number.isSafeInteger(c[0])||c[0]%60||c[1]<=0||c[1]>Math.min(c[3],c[4])||c[2]<Math.max(c[3],c[4])||c[5]<0)throw Error("invalid spot candle");
  if(m.has(c[0])&&JSON.stringify(m.get(c[0]))!==JSON.stringify(c))throw Error("conflicting spot duplicate");
  m.set(c[0],c);
 }return m;
}
function features(m,signal){
 // Coinbase timestamp is bucket START; last candle ends 60 seconds before signal.
 const last=signal-120, a=Array.from({length:61},(_,i)=>m.get(last-(60-i)*60));
 if(a.some(x=>!x))return null;
 const ret=n=>Math.log(a[60][4]/a[60-n][4]);
 const recent=a.slice(-15), rv=Math.sqrt(recent.slice(1).reduce((s,c,i)=>s+Math.log(c[4]/recent[i][4])**2,0));
 const v=a.slice(-5).reduce((s,c)=>s+c[5],0), base=a.slice(0,-5).reduce((s,c)=>s+c[5],0)/56*5;
 return [ret(3)*1000,ret(15)*1000,ret(60)*1000,rv*1000,Math.log((v+1)/(base+1))];
}
function quote(c){const p=q=>{if(q?.close_dollars!=null&&/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(String(q.close_dollars)))return Number(q.close_dollars);if(q?.close_dollars==null&&Number.isInteger(q?.close)&&q.close>=0&&q.close<=100)return q.close/100;throw Error("bad quote");}; const bid=p(c.yes_bid),ask=p(c.yes_ask);if(bid>ask)throw Error("crossed quote");return {bid,ask,mid:(bid+ask)/2};}
function normalize(rec){
 const m=rec.market,t=stamp(m?.close_time),o=stamp(m?.open_time);
 if(!m||!m.ticker?.startsWith("KXBTC15M-")||rec.ticker!==m.ticker||!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true||!Number.isSafeInteger(t)||t%900||!Number.isSafeInteger(o)||o>t-780)throw Error("bad market");
 const at=ts=>{const c=rec.candles.filter(x=>x.end_period_ts===ts);if(c.length!==1)throw Error("missing/duplicate quote");return quote(c[0]);};
 return {t,ticker:m.ticker,y:Number(m.result==="yes"),prev:at(t-720),signal:at(t-600),entry:at(t-540)};
}
const baseX=r=>[100*(r.signal.mid-r.prev.mid),100*(r.signal.ask-r.signal.bid)];
function fit(rows,withSpot,penalty=.05){
 const x=r=>withSpot?[...baseX(r),...r.spot]:baseX(r), xs=rows.map(x), n=rows.length,d=xs[0].length;
 const mean=Array.from({length:d},(_,j)=>xs.reduce((s,a)=>s+a[j],0)/n);
 const sd=mean.map((m,j)=>Math.max(.0001,Math.sqrt(xs.reduce((s,a)=>s+(a[j]-m)**2,0)/n)));
 const z=r=>[1,...x(r).map((v,j)=>Math.max(-5,Math.min(5,(v-mean[j])/sd[j])))];
 const offset=r=>Math.log(clamp(r.signal.mid)/(1-clamp(r.signal.mid)));
 const zz=rows.map(z), off=rows.map(offset), w=Array(d+1).fill(0);
 for(let iter=0;iter<300;iter++){
  const g=Array(d+1).fill(0);
  rows.forEach((r,i)=>{const p=sigmoid(off[i]+w.reduce((s,v,j)=>s+v*zz[i][j],0)),e=p-r.y;g.forEach((_,j)=>g[j]+=e*zz[i][j]);});
  w.forEach((v,j)=>w[j]-=.1*(g[j]/n+penalty*v));
 }
 return {w,mean,sd,predict:r=>clamp(sigmoid(offset(r)+w.reduce((s,v,j)=>s+v*z(r)[j],0)))};
}
const cents=x=>Math.ceil(x*100-1e-9), fee=p=>Math.ceil(7*p*(100-p)/10000), ask=(q,s)=>cents(s?q.ask:1-q.bid);
function simulate(rows,predict,slip,overhead,threshold=.03){
 let submitted=0,filled=0,wins=0,net=0,fees=0,peak=0,dd=0,streak=0,maxStreak=0,brier=0,logloss=0,spent=0;
 for(const r of rows){
  const {entry,y,...known}=r;
  const p=predict(known);
  brier+=(p-y)**2;logloss-=y*Math.log(p)+(1-y)*Math.log(1-p);
  const choices=[0,1].map(s=>{const limit=ask(known.signal,s)+1;return {s,limit,edge:(s?p:1-p)-(limit+fee(limit))/100};}).filter(a=>a.limit>0&&a.limit<100&&a.edge>=threshold).sort((a,b)=>b.edge-a.edge);
  if(!choices.length)continue;submitted++;
  const {s,limit}=choices[0];if(ask(entry,s)+slip>limit)continue;
  const f=fee(limit),win=Number(s===y),v=100*win-limit-f;
  filled++;wins+=win;fees+=f;spent+=limit+f;net+=v;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);streak=v<0?streak+1:0;maxStreak=Math.max(maxStreak,streak);
 }
 return {submitted,filled,wins,fillRate:submitted?filled/submitted:null,accuracy:filled?wins/filled:null,brier:brier/rows.length,logLoss:logloss/rows.length,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,settledDrawdownUsd:dd/100,longestLosingStreak:maxStreak,roiAfterFees:spent?net/spent:null};
}
function evaluate(k,s,monthly,batch=false,shard=-1){
 if(k.source!==K||s.source!==S||!Array.isArray(k.records)||!Array.isArray(s.candles)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid provenance or expenses");
 const start=stamp(k.requestedStart),end=stamp(k.requestedEnd),expected=(end-start)/900;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%900||end%900||expected<=0||expected>2976)throw Error("bad range");
 const m=spotIndex(s.candles), seen=new Set(),tickers=new Set(),rows=[];let bad=0,missing=0;
 for(const rec of k.records){let r;try{r=normalize(rec);}catch{bad++;continue;}
  if(seen.has(r.t)||tickers.has(r.ticker)||r.t<=start||r.t>end)throw Error("duplicate or out-of-range market");seen.add(r.t);tickers.add(r.ticker);
  const spot=features(m,r.t-600);if(!spot){missing++;continue;}rows.push({...r,spot});
 }
 rows.sort((a,b)=>a.t-b.t);
 const boundary=start+Math.floor(expected*.7)*900,trainEnd=boundary-3600,train=rows.filter(r=>r.t<=trainEnd),hold=rows.filter(r=>r.t>boundary);
 const quality={expected,validKalshi:seen.size,invalidKalshi:bad,missingSpotFeatures:missing,matched:rows.length,spotCandles:m.size,train:train.length,holdout:hold.length,trainCoverage:train.length/((trainEnd-start)/900),holdoutCoverage:hold.length/((end-boundary)/900)};
 if(train.length<100||hold.length<100||quality.trainCoverage<.95||quality.holdoutCoverage<.95)return {quality,blocker:"insufficient matched chronological coverage",profitabilityVerified:false};
 if(batch){
 const overhead=monthly*12*(end-boundary)/86400/365.2425, candidates=[];
 for(const withSpot of [false,true].filter(v=>shard<0||Number(v)===shard))for(const penalty of [.001,.003,.01,.03,.05,.1,.2,.4,.8,1.6]){
 const model=fit(train,withSpot,penalty);for(const threshold of [.01,.02,.03,.04,.05]){
 const stress=simulate(hold,model.predict,3,overhead,threshold), base=simulate(hold,model.predict,1,overhead,threshold);
 candidates.push({withSpot,penalty,threshold,base,stress,model:{w:model.w,mean:model.mean,sd:model.sd}});
 }}
 candidates.sort((a,b)=>b.stress.afterOverheadUsd-a.stress.afterOverheadUsd||a.stress.brier-b.stress.brier);
 return {quality,trainThrough:iso(trainEnd),holdoutEnd:iso(end),candidateCount:candidates.length,eligible:candidates.filter(c=>c.stress.filled>=30&&c.stress.afterOverheadUsd>0).length,candidates,profitabilityVerified:false,liveTradingAllowed:false,limitations:['Exploratory selection only; require later untouched validation','Hypothetical fills and assumed fees','100 configurations share 20 fits and one matched dataset']};
 }
 const quoteModel=fit(train,false),spotModel=fit(train,true), overhead=monthly*12*(end-boundary)/86400/365.2425;
 const predictors={market:r=>clamp(r.signal.mid),quoteOnly:quoteModel.predict,quotePlusSpot:spotModel.predict};
 return {kalshiSource:K,spotSource:S,quality,trainThrough:iso(trainEnd),holdoutStart:iso(boundary),holdoutEnd:iso(end),noTradeAfterOverheadUsd:-overhead,models:{quoteOnly:{w:quoteModel.w,mean:quoteModel.mean,sd:quoteModel.sd},quotePlusSpot:{w:spotModel.w,mean:spotModel.mean,sd:spotModel.sd}},holdout:Object.fromEntries(Object.entries(predictors).map(([k,p])=>[k,Object.fromEntries([0,1,3].map(s=>[s,simulate(hold,p,s,overhead)]))])),profitabilityVerified:false,liveTradingAllowed:false,limitations:["Exploratory reuse of examined historical dates, not fresh validation","Spot features only; settlement and prices exclusively from actual Kalshi records","Coinbase is not settlement index and historical candles do not establish real-time publication latency","Signal quote plus one cent limit, next minute quote plus slippage must fit; charge full limit; no depth/queue evidence","Assumed 7% quadratic one-contract fee, not verified historical schedule"]};
}

function restore(model,withSpot){
 const d=withSpot?7:2;
 if(!model||![model.w,model.mean,model.sd].every(Array.isArray)||model.w.length!==d+1||model.mean.length!==d||model.sd.length!==d||![...model.w,...model.mean,...model.sd].every(Number.isFinite)||model.sd.some(v=>v<=0))throw Error("invalid frozen coefficients");
 return r=>{
  const x=withSpot?[...baseX(r),...r.spot]:baseX(r);
  const z=[1,...x.map((v,j)=>Math.max(-5,Math.min(5,(v-model.mean[j])/model.sd[j])))];
  const p=clamp(r.signal.mid),offset=Math.log(p/(1-p));
  return clamp(sigmoid(offset+model.w.reduce((s,v,j)=>s+v*z[j],0)));
 };
}
function evaluateFrozen(k,s,monthly,frozen){
 if(k.source!==K||s.source!==S||frozen.kalshiSource!==K||frozen.spotSource!==S||!Array.isArray(k.records)||!Array.isArray(s.candles)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid frozen provenance or expenses");
 const start=stamp(k.requestedStart),end=stamp(k.requestedEnd),previousEnd=stamp(frozen.holdoutEnd),trained=stamp(frozen.trainThrough),expected=(end-start)/900;
 if(![start,end,previousEnd,trained].every(Number.isSafeInteger)||start%900||end%900||expected<1||expected>2976||trained>=previousEnd||start<previousEnd)throw Error("invalid or overlapping frozen validation range");
 const predictors={market:r=>clamp(r.signal.mid),quoteOnly:restore(frozen.models?.quoteOnly,false),quotePlusSpot:restore(frozen.models?.quotePlusSpot,true)};
 const m=spotIndex(s.candles), seen=new Set(),tickers=new Set(),rows=[];let bad=0,missing=0;
 for(const rec of k.records){let r;try{r=normalize(rec);}catch{bad++;continue;}
  if(seen.has(r.t)||tickers.has(r.ticker)||r.t<=start||r.t>end)throw Error("duplicate or out-of-range frozen market");
  seen.add(r.t);tickers.add(r.ticker);
  const spot=features(m,r.t-600);if(!spot){missing++;continue;}rows.push({...r,spot});
 }
 rows.sort((a,b)=>a.t-b.t);
 const quality={expected,validKalshi:seen.size,invalidKalshi:bad,missingSpotFeatures:missing,matched:rows.length,spotCandles:m.size,coverage:rows.length/expected};
 if(rows.length<100||quality.coverage<.95)return {quality,blocker:"insufficient frozen validation coverage",profitabilityVerified:false,liveTradingAllowed:false};
 const overhead=monthly*12*(end-start)/86400/365.2425;
 if(frozen.candidate){const c=frozen.candidate,p=restore(c.model,c.withSpot);if(!Number.isFinite(c.threshold)||c.threshold<.01||c.threshold>.05)throw Error('invalid threshold');return {quality,validationStart:iso(start),validationEnd:iso(end),candidate:c,results:Object.fromEntries([0,1,3].map(slip=>[slip,simulate(rows,p,slip,overhead,c.threshold)])),profitabilityVerified:false,liveTradingAllowed:false};}
 const results=Object.fromEntries(Object.entries(predictors).map(([name,p])=>[name,Object.fromEntries([0,1,3].map(slip=>[slip,simulate(rows,p,slip,overhead)]))]));
 // Daily paired score differences; positive means the spot model is worse.
 const days=new Map();
 for(const r of rows){const day=iso(r.t-1).slice(0,10),{y,entry,...known}=r;
  const v=days.get(day)||{day,count:0,spotMinusMarketBrierSum:0};
  v.count++;v.spotMinusMarketBrierSum+=(predictors.quotePlusSpot(known)-y)**2-(predictors.market(known)-y)**2;days.set(day,v);
 }
 return {kalshiSource:K,spotSource:S,quality,trainedThrough:frozen.trainThrough,priorEvaluationEnd:frozen.holdoutEnd,validationStart:iso(start),validationEnd:iso(end),frozenParameters:frozen.models,results,noTradeAfterOverheadUsd:-overhead,dailyPairedScores:[...days.values()],profitabilityVerified:false,liveTradingAllowed:false,limitations:["Fixed parameters and thresholds; no refitting on validation data","Later historical dates may already have been examined by other strategies; not pristine prospective data","Hypothetical fills at full precommitted limit; no queue or depth evidence","Spot OHLCV predictors only; actual Kalshi quotes and settlements determine P&L","Assumed fee schedule and annualized monthly overhead"]};
}

async function collectSpot(get,start,end){
 const from=start-7200,to=end, rows=[];
 for(let lo=from;lo<to;lo+=240*60){
  const hi=Math.min(to,lo+240*60),data=await get(lo,hi);
  if(!Array.isArray(data))throw Error("spot response not array");
  rows.push(...data.filter(c=>Array.isArray(c)&&c[0]>=lo&&c[0]<hi));
 }
 const m=spotIndex(rows);return {source:S,requestedStart:iso(from),requestedEnd:iso(to),expected:(to-from)/60,candles:[...m.values()].sort((a,b)=>a[0]-b[0])};
}
async function tests(){
 let n=0;const ok=(v,msg)=>{if(!v)throw Error(msg);n++;};
 const t=1800000000, c=i=>[t+i*60,99,102,100,100+Math.sin(i/10),1], raw=Array.from({length:6200},(_,i)=>c(i-120)),m=spotIndex(raw), f=features(m,t+300);
 ok(f?.length===5&&f.every(Number.isFinite),"valid feature vector");
 const changed=new Map(m);changed.set(t+240,[t+240,99,900,100,800,99]);ok(JSON.stringify(f)===JSON.stringify(features(changed,t+300)),"future or last minute ignored");
 changed.delete(t+180);ok(features(changed,t+300)===null,"missing past candle rejects");
 ok(spotIndex([raw[0],raw[0]]).size===1,"identical duplicate");
 let err=false;try{spotIndex([raw[0],[...raw[0].slice(0,5),9]])}catch{err=true;}ok(err,"conflicting duplicate");
 const rec=i=>{const end=t+i*900,ticker="KXBTC15M-"+i, q=(time,b,a)=>({end_period_ts:time,yes_bid:{close:b},yes_ask:{close:a}});return {ticker,market:{ticker,close_time:iso(end),open_time:iso(end-900),status:"finalized",result:i%2?"yes":"no"},candles:[q(end-720,40,42),q(end-600,49,51),q(end-540,48,50)]};};
 const records=Array.from({length:400},(_,i)=>rec(i+1)),k={source:K,requestedStart:iso(t),requestedEnd:iso(t+400*900),records},s={source:S,candles:raw};
 const a=evaluate(k,s,27);ok(a.quality.train===276&&a.quality.holdout===120,"purged holdout");ok(a.holdout.quotePlusSpot[1].brier>=0,"proper score");
 const batch=evaluate(k,s,27,true);ok(batch.candidateCount===100&&batch.candidates.length===100&&batch.profitabilityVerified===false,"batch grid and safety");
 const b=evaluate({...k,records:records.map((r,i)=>i>=280?{...r,market:{...r.market,result:r.market.result==="yes"?"no":"yes"}}:r)},s,27);
 ok(JSON.stringify(a.models)===JSON.stringify(b.models),"holdout labels cannot train");ok(a.holdout.quotePlusSpot[1].submitted===b.holdout.quotePlusSpot[1].submitted,"holdout outcomes cannot select entries");
 ok(a.noTradeAfterOverheadUsd<0,"overhead even no trade");ok(evaluate(k,{...s,candles:raw.slice(0,200)},27).blocker,"missing spot coverage");
 err=false;try{evaluate({...k,source:S},s,27)}catch{err=true;}ok(err,"spot cannot substitute outcomes");
 const r={...normalize(records[0]),spot:f};const sim=simulate([r],known=>{ok(!("y" in known)&&!("entry" in known),"causal callback");return .9;},1,1);
 ok(sim.filled===1&&Math.abs(sim.afterFeesUsd-.46)<1e-9&&sim.afterOverheadUsd<0,"limit fee and expenses");
 ok(simulate([{...r,entry:{ask:.6,bid:.59}}],()=>.9,1,1).filled===0,"no fill adverse price");
 const calls=[];const archive=await collectSpot(async(lo,hi)=>{calls.push([lo,hi]);return [c((lo-t)/60),c((hi-t)/60)];},t,t+86400);ok(calls.length===7&&archive.candles.length===7,"bounded chunks and out-of-range filter");
 const frozen={...a,holdoutEnd:iso(t+280*900)};
 const later={...k,requestedStart:iso(t+280*900),records:records.slice(280)};
 const fr=evaluateFrozen(later,s,27,frozen);
 ok(fr.quality.matched===120&&fr.results.quotePlusSpot[1].brier>=0,"frozen validation");
 ok(JSON.stringify(fr.frozenParameters)===JSON.stringify(a.models),"frozen coefficients unchanged");
 ok(Math.abs(fr.results.market[1].operatingCostUsd-a.holdout.market[1].operatingCostUsd)<1e-9,"full validation expense");
 const flipped={...later,records:later.records.map(r=>({...r,market:{...r.market,result:r.market.result==="yes"?"no":"yes"}}))};
 const fr2=evaluateFrozen(flipped,s,27,frozen);
 ok(fr.results.quotePlusSpot[1].submitted===fr2.results.quotePlusSpot[1].submitted,"frozen entries independent of outcomes");
 err=false;try{evaluateFrozen(k,s,27,frozen)}catch{err=true;}ok(err,"reject overlap");
 err=false;try{evaluateFrozen(later,s,27,{...frozen,models:{...frozen.models,quoteOnly:{...frozen.models.quoteOnly,sd:[0,1]}}})}catch{err=true;}ok(err,"reject corrupted coefficients");
 ok(evaluateFrozen({...later,records:later.records.slice(0,5)},s,27,frozen).blocker,"reject insufficient coverage");
 return n;
}
return {evaluate,evaluateFrozen,collectSpot,tests};
}
import {readFileSync,writeFileSync} from "node:fs";
const e=engine(),[mode,a,b,c,d]=process.argv.slice(2);
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const write=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2)+"\n");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function get(lo,hi){
 const u=new URL("https://api.exchange.coinbase.com/products/BTC-USD/candles");
 u.search=new URLSearchParams({granularity:"60",start:new Date(lo*1000).toISOString(),end:new Date(hi*1000).toISOString()});
 for(let i=0;i<5;i++){try{await sleep(400);const r=await fetch(u,{headers:{"User-Agent":"paper-btc-research/1.0"},signal:AbortSignal.timeout(20000)});if(r.ok)return await r.json();if(r.status<500&&r.status!==429)throw Object.assign(Error("HTTP "+r.status),{permanent:true});throw Error("HTTP "+r.status);}catch(err){if(err.permanent||i===4)throw err;await sleep(1000*2**i);}}
}
if(mode==="test")console.log(JSON.stringify({assertionsPassed:await e.tests()}));
else if(mode==="collect"){const k=read(a),start=Date.parse(k.requestedStart)/1000,end=Date.parse(k.requestedEnd)/1000;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start||end-start>31*86400||end>Date.now()/1000)throw Error("invalid dates");const s=await e.collectSpot(get,start,end);write(b,s);console.log(JSON.stringify({spotCandles:s.candles.length,expected:s.expected}));}
else if(mode==="batch"){const r=e.evaluate(read(a),read(b),Number(read("operating_costs.json").total),true,d===undefined?-1:Number(d));write(c,r);console.log(JSON.stringify({quality:r.quality,candidateCount:r.candidateCount,eligible:r.eligible,blocker:r.blocker}));if(r.blocker)process.exitCode=2;}
else if(mode==="report"){const r=e.evaluate(read(a),read(b),Number(read("operating_costs.json").total));write(c,r);console.log(JSON.stringify(r,null,2));if(r.blocker)process.exitCode=2;}
else if(mode==="frozen"){const r=e.evaluateFrozen(read(a),read(b),Number(read("operating_costs.json").total),read(c));write(d,r);console.log(JSON.stringify(r,null,2));if(r.blocker)process.exitCode=2;}
else throw Error("test | collect KALSHI.json SPOT.json | report KALSHI.json SPOT.json REPORT.json | frozen KALSHI.json SPOT.json MODEL.json REPORT.json");
