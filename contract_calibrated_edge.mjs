// Paper-only, fixed calibrated probability and cost-aware abstention research.
function quote(q){
 if(!q||typeof q!=="object")throw Error("missing quote");
 if(q.close_dollars!=null){const s=String(q.close_dollars);if(!/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(s))throw Error("bad dollar quote");return Math.round(Number(s)*10000);}
 if(Number.isInteger(q.close)&&q.close>=0&&q.close<=100)return q.close*100;
 throw Error("bad quote units");
}

function normalize(rec){
 const m=rec.market,t=Date.parse(m?.close_time)/1000,o=Date.parse(m?.open_time)/1000;
 if(!m||!m.ticker?.startsWith("KXBTC15M-")||rec.ticker!==m.ticker||!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true||!Number.isSafeInteger(t)||t%900||!Number.isSafeInteger(o)||o>t-780)throw Error("invalid settled contract");
 function at(time){const cs=rec.candles.filter(c=>c.end_period_ts===time);if(cs.length!==1)throw Error("missing or duplicate quote");const bid=quote(cs[0].yes_bid),ask=quote(cs[0].yes_ask);if(bid>ask)throw Error("crossed quote");return {bid,ask,mid:(bid+ask)/20000};}
 const a=at(t-720),b=at(t-600),c=at(t-540);
 return {ticker:m.ticker,t,mid:b.mid,prev:a.mid,bid:c.bid,ask:c.ask,y:Number(m.result==="yes")};
}

function key(r){return Math.min(9,Math.floor(r.mid*10))+":"+Math.sign(Math.round((r.mid-r.prev)*10000));}

function fit(rows){
 const bins={};
 for(const r of rows){const k=key(r),b=bins[k]??={n:0,wins:0,midSum:0};b.n++;b.wins+=r.y;b.midSum+=r.mid;}
 return bins;
}

function predict(bins,r){
 const b=bins[key(r)];
 // Fixed 50 pseudo-observation prior centered at the current market midpoint.
 // Learn a residual, not an unconditional probability that ignores quote level.
 return Math.min(.995,Math.max(.005,r.mid+(b?(b.wins-b.midSum)/(b.n+50):0)));
}

function cost(r,side,slip){
 const p=Math.ceil((side===1?r.ask:10000-r.bid)/100)+slip;
 if(p<=0||p>=100)return null;
 return {p,fee:Math.ceil(7*p*(100-p)/10000)};
}

function pick(r,p){
 // One fixed threshold, no optimization. Decisions use nominal 1c execution.
 const options=[0,1].map(side=>{const c=cost(r,side,1);return {side,edge:c?(side?p:1-p)-(c.p+c.fee)/100:-Infinity};}).sort((a,b)=>b.edge-a.edge);
 return options[0].edge>=.03?options[0].side:null;
}

function simulate(rows,from,to,monthly,decide,slip){
 let n=0,wins=0,gross=0,fees=0,net=0,peak=0,dd=0,streak=0,maxStreak=0,spent=0,unfillable=0,abstain=0;
 const dayNet={};
 for(let t=from+900;t<=to;t+=900)dayNet[new Date(t*1000).toISOString().slice(0,10)]??=0;
 for(const r of rows){const s=decide(r);if(s===null){abstain++;continue;}const c=cost(r,s,slip);if(!c){unfillable++;continue;}
 const win=Number(s===r.y),g=100*win-c.p,v=g-c.fee;n++;wins+=win;gross+=g;fees+=c.fee;spent+=c.p+c.fee;net+=v;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);streak=v<0?streak+1:0;maxStreak=Math.max(maxStreak,streak);dayNet[new Date(r.t*1000).toISOString().slice(0,10)]+=v;
 }
 const overhead=monthly*12*(to-from)/86400/365.2425;
 return {trades:n,wins,accuracy:n?wins/n:null,abstain,unfillable,grossUsd:gross/100,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,settledDrawdownUsd:dd/100,longestLosingStreak:maxStreak,roiAfterFees:spent?net/spent:null,breakEvenOverheadCentsPerTrade:n?100*overhead/n:null,utcSettlementDayNetAfterFeesUsd:Object.fromEntries(Object.entries(dayNet).map(([k,v])=>[k,v/100]))};
}

function evaluate(archive,monthly){
 if(archive.source!=="actual Kalshi KXBTC15M settlements and historical quote candles"||!Array.isArray(archive.records)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid archive provenance or costs");
 const start=Date.parse(archive.requestedStart)/1000,end=Date.parse(archive.requestedEnd)/1000;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%900||end%900||end<=start||end-start>31*86400)throw Error("invalid range");
 const rows=[],rejects={},seen=new Set(),times=new Set();
 for(const rec of archive.records){let r;try{r=normalize(rec);}catch(e){rejects[e.message]=(rejects[e.message]||0)+1;continue;}
 if(seen.has(r.ticker)||times.has(r.t)||r.t<=start||r.t>end)throw Error("duplicate or out-of-range contract");seen.add(r.ticker);times.add(r.t);rows.push(r);}
 rows.sort((a,b)=>a.t-b.t);
 const expected=(end-start)/900,boundary=start+Math.floor(expected*.7)*900;
 // Purge last four intervals before holdout to give settlement metadata time to become available.
 // Historical availability timestamps remain unverified.
 const train=rows.filter(r=>r.t<=boundary-3600),hold=rows.filter(r=>r.t>boundary);
 const devExpected=(boundary-3600-start)/900,holdExpected=(end-boundary)/900;
 const quality={expected,valid:rows.length,coverage:rows.length/expected,rejects,collectionErrors:archive.errors?.length??null,trainWindows:train.length,trainExpected:devExpected,holdoutWindows:hold.length,holdoutExpected:holdExpected,purgedWindows:rows.filter(r=>r.t>boundary-3600&&r.t<=boundary).length};
 if(devExpected<=0||train.length<100||hold.length<100||train.length/devExpected<.95||hold.length/holdExpected<.95)return {quality,blocker:"Insufficient chronological data or coverage",profitabilityVerified:false,liveTradingAllowed:false};
 const bins=fit(train),fns={noTrade:()=>null,marketFavorite:r=>Number(r.mid>=.5),marketImpliedEdge:r=>pick(r,r.mid),calibratedEdge:r=>pick(r,predict(bins,r))};
 const report={};
 for(const [name,fn] of Object.entries(fns))report[name]=Object.fromEntries([0,1,3].map(s=>[s,simulate(hold,boundary,end,monthly,fn,s)]));
 const brier=fn=>hold.reduce((s,r)=>s+(fn(r)-r.y)**2,0)/hold.length;
 return {source:archive.source,quality,trainStart:archive.requestedStart,trainThrough:new Date((boundary-3600)*1000).toISOString(),holdoutStart:new Date(boundary*1000).toISOString(),holdoutEnd:archive.requestedEnd,monthlyOperatingUsd:monthly,model:"Fixed ten midpoint bins x three momentum signs, residual shrinkage with 50 pseudo-observations; no holdout fitting; 3c minimum expected edge after nominal fees and slippage",bins,holdoutBrier:{rawMarketMid:brier(r=>r.mid),calibrated:brier(r=>predict(bins,r))},holdout:report,profitabilityVerified:false,liveTradingAllowed:false,limitations:["Historical quotes, not actual fills; no order book depth or guaranteed execution","One minute between signal and hypothetical entry; quote used to decide at entry","Fee assumption 7% quadratic rounded up per one-contract entry, not historical fee verification","One-hour purge is a conservative assumption, historical settlement availability unverified","Daily P&L grouped by UTC settlement day; operating cost only deducted in aggregate","Single holdout is exploratory; no statistical significance or future profitability claim"]};
}

function selftest(){
 let n=0;const ok=(x,m)=>{if(!x)throw Error(m);n++;};
 const start=1800000000,iso=t=>new Date(t*1000).toISOString(),c=(t,b,a)=>({end_period_ts:t,yes_bid:{close_dollars:b},yes_ask:{close_dollars:a}});
 const rec=(i,y="yes")=>{const t=start+i*900,ticker="KXBTC15M-test-"+i;return {ticker,market:{ticker,close_time:iso(t),open_time:iso(t-900),result:y,status:"finalized"},candles:[c(t-720,"0.40","0.42"),c(t-600,"0.49","0.51"),c(t-540,"0.50","0.52"),c(t,"0.99","1.00")]};};
 const r=normalize(rec(1));ok(r.mid===.5&&r.ask===5200,"quotes");
 ok(JSON.stringify(r)===JSON.stringify(normalize({...rec(1),candles:rec(1).candles.slice(0,3)})),"ignore future");
 ok(quote({close:57})===5700&&quote({close_dollars:"0.5701"})===5701,"units");
 const b=fit(Array(100).fill(r));ok(Math.abs(predict(b,r)-5/6)<1e-9,"shrinkage");
 ok(predict({},r)===.5,"unseen bin fallback");ok(pick(r,.5)===null,"avoid no edge");ok(pick(r,.8)===1&&pick(r,.2)===0,"both sides");
 ok(cost(r,1,1).p===53&&cost(r,1,1).fee===2&&cost(r,0,1).p===51,"execution");
 const s=simulate([r,{...r,y:0,t:r.t+900}],start,start+1800,27,()=>1,1);
 ok(s.trades===2&&s.wins===1&&s.feesUsd===.04&&s.afterFeesUsd===-.10,"accounting");
 ok(s.settledDrawdownUsd===.55&&s.longestLosingStreak===1,"drawdown");
 ok(s.afterOverheadUsd<s.afterFeesUsd,"expenses");
 ok(simulate([],start,start+1800,27,()=>null,1).afterOverheadUsd<0,"expense no trades");
 const records=Array.from({length:400},(_,i)=>rec(i+1,i<280?"yes":"no"));
 const a={source:"actual Kalshi KXBTC15M settlements and historical quote candles",requestedStart:iso(start),requestedEnd:iso(start+400*900),records,errors:[]};
 const result=evaluate(a,27);ok(result.quality.trainWindows===276&&result.quality.holdoutWindows===120&&result.quality.purgedWindows===4,"split and purge");
 const flipped=evaluate({...a,records:records.map((x,i)=>i>=280?{...x,market:{...x.market,result:"yes"}}:x)},27);
 ok(JSON.stringify(result.bins)===JSON.stringify(flipped.bins),"holdout outcomes cannot affect model");
 ok(result.holdout.calibratedEdge[1].trades===flipped.holdout.calibratedEdge[1].trades,"holdout outcomes cannot affect entries");
 ok(result.holdout.calibratedEdge[1].afterFeesUsd<flipped.holdout.calibratedEdge[1].afterFeesUsd,"settlement P&L changes");
 ok(result.holdout.calibratedEdge[3].afterFeesUsd<result.holdout.calibratedEdge[1].afterFeesUsd,"stress costs");
 ok(evaluate({...a,records:records.slice(0,290)},27).blocker,"missing coverage");
 let rejected=false;try{evaluate({...a,records:[...records,records[0]]},27);}catch{rejected=true;}ok(rejected,"duplicate rejected");
 rejected=false;try{evaluate({...a,source:"spot"},27);}catch{rejected=true;}ok(rejected,"spot rejected");
 return n;
}

import {readFileSync,writeFileSync} from 'node:fs';
if(process.argv[2]==='test')console.log(JSON.stringify({assertionsPassed:selftest()}));
else {const a=JSON.parse(readFileSync(process.argv[2],'utf8'));const monthly=Number(JSON.parse(readFileSync('operating_costs.json','utf8')).total);const result=evaluate(a,monthly);const json=JSON.stringify(result,null,2)+'\n';writeFileSync(process.argv[3]||'calibrated_report.json',json);console.log(json);if(result.blocker)process.exitCode=2;}
