// Paper-only, exploratory continuous logistic offset calibration. No network or trading calls.
function engine(){
 const source="actual Kalshi KXBTC15M settlements and historical quote candles";
 const stamp=s=>Date.parse(s)/1000, clamp=x=>Math.max(.005,Math.min(.995,x));
 function read(a){
  const start=stamp(a.requestedStart),end=stamp(a.requestedEnd);
  if(a.source!==source||!Array.isArray(a.records)||!Number.isInteger(start)||!Number.isInteger(end)||start%900||end%900||end<=start)throw Error("bad archive");
  const seen=new Set(),tickers=new Set(),rows=[];let rejected=0;
  const price=v=>{if(v?.close_dollars!=null&&/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(String(v.close_dollars)))return +v.close_dollars;if(v?.close_dollars==null&&Number.isInteger(v?.close)&&v.close>=0&&v.close<=100)return v.close/100;throw Error("invalid quote");};
  for(const rec of a.records){let row;
   try{const m=rec.market,t=stamp(m.close_time);
    if(!m.ticker?.startsWith("KXBTC15M-")||rec.ticker!==m.ticker||!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true||!Number.isInteger(t)||t%900||!Number.isFinite(stamp(m.open_time))||stamp(m.open_time)>t-780)throw Error("bad market");
    const q=ts=>{const cs=rec.candles.filter(c=>c.end_period_ts===ts);if(cs.length!==1)throw Error("missing/duplicate candle");const bid=price(cs[0].yes_bid),ask=price(cs[0].yes_ask);if(bid>ask)throw Error("crossed");return {bid,ask,mid:(bid+ask)/2};};
    row={t,ticker:m.ticker,y:Number(m.result==="yes"),prev:q(t-720),signal:q(t-600),entry:q(t-540)};
   }catch{rejected++;continue;}
   if(row.t<=start||row.t>end||seen.has(row.t)||tickers.has(row.ticker))throw Error("duplicate/out-of-range");
   seen.add(row.t);tickers.add(row.ticker);rows.push(row);
  }
  rows.sort((a,b)=>a.t-b.t);const expected=(end-start)/900;
  return {start,end,rows,quality:{expected,matched:rows.length,missing:expected-rows.length,rejected,coverage:rows.length/expected}};
 }
 const {fit,predict}=(function logisticCore(){
 const logit=p=>Math.log(p/(1-p)),sigmoid=z=>1/(1+Math.exp(-z));
 const x=(r,k)=>k==="biasOnly"?[1]:[1,Math.max(-3,Math.min(3,10*(r.signal.mid-r.prev.mid))),Math.max(-3,Math.min(3,logit(clamp(r.signal.mid))))];
 function fit(rows,k){const w=Array(x(rows[0],k).length).fill(0);for(let iter=0;iter<400;iter++){const g=w.map(()=>0);for(const r of rows){const v=x(r,k),p=sigmoid(logit(clamp(r.signal.mid))+w.reduce((s,b,i)=>s+b*v[i],0));for(let i=0;i<w.length;i++)g[i]+=(p-r.y)*v[i];}for(let i=0;i<w.length;i++)w[i]-=.2*(g[i]/rows.length+.05*w[i]);}return w;}
 function predict(r,w,k){return clamp(sigmoid(logit(clamp(r.signal.mid))+w.reduce((s,b,i)=>s+b*x(r,k)[i],0)));}
 return {fit,predict};
})();
 const fee=p=>Math.ceil(7*p*(100-p)/10000),ask=(q,y)=>Math.ceil(100*(y?q.ask:1-q.bid)-1e-9);
 function simulate(rows,predictor,slip,overhead,threshold=.03){
  let submitted=0,filled=0,wins=0,fees=0,net=0,peak=0,dd=0,brier=0,marketBrier=0;const daily={};
  for(const r of rows){const {y,entry,...known}=r,p=predictor(known);brier+=(p-y)**2;marketBrier+=(clamp(r.signal.mid)-y)**2;
   const day=new Date((r.t-1)*1000).toISOString().slice(0,10),d=daily[day]??{evaluated:0,submitted:0,filled:0,wins:0,feesCents:0,netCents:0,brierDeltaSum:0};daily[day]=d;d.evaluated++;d.brierDeltaSum+=(p-y)**2-(clamp(r.signal.mid)-y)**2;
   const picks=[0,1].map(s=>{const limit=ask(known.signal,s)+1;return {s,limit,edge:(s?p:1-p)-(limit+fee(limit))/100};}).filter(c=>c.limit>0&&c.limit<100&&c.edge>=threshold).sort((a,b)=>b.edge-a.edge);
   if(!picks.length)continue;submitted++;d.submitted++;const {s,limit}=picks[0];if(ask(entry,s)+slip>limit)continue;
   const f=fee(limit),win=Number(s===y),gain=100*win-limit-f;filled++;wins+=win;fees+=f;net+=gain;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);d.filled++;d.wins+=win;d.feesCents+=f;d.netCents+=gain;
  }
  return {evaluated:rows.length,submitted,filled,wins,losses:filled-wins,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,drawdownUsd:dd/100,brier:brier/rows.length,marketBrier:marketBrier/rows.length,daily};
 }
 function evaluate(a,b,monthly=27){const train=read(a),hold=read(b);
  if(train.end>hold.start)throw Error("overlapping training/validation");
  if([train,hold].some(x=>x.rows.length<100||x.quality.coverage<.95))throw Error("insufficient coverage");
  if(!Number.isFinite(monthly)||monthly<0)throw Error("invalid overhead");
  // Exclude the final hour of training to allow settlement availability.
  const rows=train.rows.filter(r=>r.t<=train.end-3600),overhead=monthly*12*(hold.end-hold.start)/86400/365.2425;
  const models=Object.fromEntries(["biasOnly","momentumLogit"].map(k=>[k,fit(rows,k)]));
  const predictors={market:r=>clamp(r.signal.mid),biasOnly:r=>predict(r,models.biasOnly,"biasOnly"),momentumLogit:r=>predict(r,models.momentumLogit,"momentumLogit")};
  const results=Object.fromEntries(Object.entries(predictors).map(([k,p])=>[k,Object.fromEntries([1,3].map(s=>[s,simulate(hold.rows,p,s,overhead)]))]));
  return {source,paperOnly:true,exploratory:true,profitabilityVerified:false,trainedThrough:new Date((train.end-3600)*1000).toISOString(),validationStart:new Date(hold.start*1000).toISOString(),validationEnd:new Date(hold.end*1000).toISOString(),train:train.quality,holdout:hold.quality,trainingRows:rows.length,models,results,noTradeAfterOverheadUsd:-overhead,assumptions:["No spot proxies used","Precommitted quote plus one cent limit; next minute quote plus slippage must fit; hypothetical fills at full limit","Assumed 7% quadratic fee rounded upward; no depth evidence","Regularized logistic offset: market log odds plus either intercept only or continuous quote momentum and market log odds; 400 fixed gradient steps, L2 0.05; no holdout tuning; previously examined dates"]};
 }
 function selftest(){let n=0;const ok=(v)=>{if(!v)throw Error("test "+n);n++;},t=1800000000,iso=x=>new Date(x*1000).toISOString(),fixture=(s,count)=>({source,requestedStart:iso(s),requestedEnd:iso(s+count*900),records:Array.from({length:count},(_,i)=>{const end=s+(i+1)*900,ticker="KXBTC15M-"+end,q=(at,b,a)=>({end_period_ts:at,yes_bid:{close:b},yes_ask:{close:a}});return {ticker,market:{ticker,open_time:iso(end-900),close_time:iso(end),status:"finalized",result:"yes"},candles:[q(end-720,39,41),q(end-600,49,51),q(end-540,49,51)]};})});
 const a=fixture(t,120),b=fixture(t+120*900,120),res=evaluate(a,b);
 ok(res.trainingRows===116);ok(res.holdout.matched===120);ok(res.results.biasOnly[1].filled===120);ok(res.results.biasOnly[1].wins===120);ok(res.results.biasOnly[1].feesUsd===2.4);ok(Math.abs(res.results.biasOnly[1].afterFeesUsd-55.2)<1e-9);ok(res.results.biasOnly[3].filled===0);ok(res.results.market[1].filled===0);
 const flipped={...b,records:b.records.map(r=>({...r,market:{...r.market,result:"no"}}))},other=evaluate(a,flipped);
 ok(JSON.stringify(res.models)===JSON.stringify(other.models));ok(other.results.biasOnly[1].drawdownUsd===64.8);ok(other.results.biasOnly[1].losses===120);
 let bad=false;try{evaluate(a,a)}catch{bad=true}ok(bad);bad=false;try{read({...a,records:[...a.records,a.records[0]]})}catch{bad=true}ok(bad);
 ok(read({...a,records:a.records.slice(1)}).quality.missing===1);ok(res.noTradeAfterOverheadUsd<0);return n;}
 return {evaluate,selftest};
}
import {readFileSync,writeFileSync} from 'node:fs';
const e=engine(),[mode,a,b,out]=process.argv.slice(2);
if(mode==='test')console.log(JSON.stringify({assertionsPassed:e.selftest()}));else if(mode==='report'){const load=p=>JSON.parse(readFileSync(p,'utf8'));const result=e.evaluate(load(a),load(b),Number(load('operating_costs.json').total));writeFileSync(out,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({...result,models:undefined,results:Object.fromEntries(Object.entries(result.results).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([s,m])=>[s,{...m,daily:undefined}]))]))}));}else throw Error('test or report TRAIN HOLD OUT');
