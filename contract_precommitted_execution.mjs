// Paper-only execution timing audit. No order API.
function engine(){
 const SOURCE="actual Kalshi KXBTC15M settlements and historical quote candles";
 const iso=t=>new Date(t*1000).toISOString();
 const parse=s=>Date.parse(s)/1000;
 function price(q){
  if(q?.close_dollars!=null && /^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(String(q.close_dollars)))return Math.round(Number(q.close_dollars)*10000);
  if(q?.close_dollars==null && Number.isInteger(q?.close)&&q.close>=0&&q.close<=100)return q.close*100;
  throw Error("bad quote");
 }
 function normalize(rec){
  const m=rec.market,t=parse(m?.close_time),o=parse(m?.open_time);
  if(!m||!m.ticker?.startsWith("KXBTC15M-")||rec.ticker!==m.ticker||!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true||!Number.isSafeInteger(t)||t%900||!Number.isSafeInteger(o)||o>t-780)throw Error("bad market");
  function at(time){const cs=rec.candles.filter(c=>c.end_period_ts===time);if(cs.length!==1)throw Error("missing/duplicate quote");const bid=price(cs[0].yes_bid),ask=price(cs[0].yes_ask);if(bid>ask)throw Error("crossed quote");return {bid,ask,mid:(bid+ask)/20000};}
  return {ticker:m.ticker,t,y:Number(m.result==="yes"),prev:at(t-720),signal:at(t-600),entry:at(t-540)};
 }
 const fee=p=>Math.ceil(7*p*(100-p)/10000);
 const ask=(q,s)=>Math.ceil((s===1?q.ask:10000-q.bid)/100);
 const key=r=>Math.min(9,Math.floor(r.signal.mid*10))+":"+Math.sign(Math.round((r.signal.mid-r.prev.mid)*10000));
 function fit(rows){const bins={};for(const r of rows){const b=bins[key(r)]??={n:0,residual:0};b.n++;b.residual+=r.y-r.signal.mid;}return bins;}
 function predict(bins,r){const b=bins[key(r)];return Math.max(.005,Math.min(.995,r.signal.mid+(b?b.residual/(b.n+50):0)));}
 // All order decisions use only signal and prior quotes; limit is fixed before next quote.
 function order(signal,side,prob=null){
  if(side!==0&&side!==1)return null;
  const limit=ask(signal,side)+1;
  if(limit<=0||limit>=100)return null;
  if(prob!==null&&(side?prob:1-prob)-(limit+fee(limit))/100<.03)return null;
  return {side,limit};
 }
 function chooseEdge(r,p){const a=[0,1].map(s=>order(r.signal,s,p)).filter(Boolean);a.sort((x,y)=>((y.side?p:1-p)-(y.limit+fee(y.limit))/100)-((x.side?p:1-p)-(x.limit+fee(x.limit))/100));return a[0]??null;}
 function simulate(rows,from,to,monthly,decide,slip){
  let submitted=0,filled=0,wins=0,fees=0,gross=0,net=0,peak=0,dd=0,streak=0,maxStreak=0,spent=0;const days={};
  for(let t=from+900;t<=to;t+=900)days[iso(t).slice(0,10)]??=0;
  for(const r of rows){
   // Deliberately exclude entry and outcome from decision callback.
   const ord=decide({ticker:r.ticker,t:r.t,prev:r.prev,signal:r.signal});
   if(!ord)continue;submitted++;
   if(ask(r.entry,ord.side)+slip>ord.limit)continue;
   // Charge the full precommitted limit, even when next quote is cheaper.
   const p=ord.limit,f=fee(p),w=Number(ord.side===r.y),g=100*w-p,v=g-f;
   filled++;wins+=w;fees+=f;gross+=g;net+=v;spent+=p+f;peak=Math.max(peak,net);dd=Math.max(dd,peak-net);streak=v<0?streak+1:0;maxStreak=Math.max(maxStreak,streak);days[iso(r.t).slice(0,10)]+=v;
  }
  const overhead=monthly*12*(to-from)/86400/365.2425;
  return {submitted,filled,unfilled:submitted-filled,abstained:rows.length-submitted,fillRate:submitted?filled/submitted:null,wins,accuracy:filled?wins/filled:null,grossUsd:gross/100,feesUsd:fees/100,afterFeesUsd:net/100,operatingCostUsd:overhead,afterOverheadUsd:net/100-overhead,settledDrawdownUsd:dd/100,longestLosingStreak:maxStreak,roiAfterFees:spent?net/spent:null,utcDailyNetAfterFeesUsd:Object.fromEntries(Object.entries(days).map(([k,v])=>[k,v/100]))};
 }
 function evaluate(archive,monthly){
  if(archive.source!==SOURCE||!Array.isArray(archive.records)||!Number.isFinite(monthly)||monthly<0)throw Error("invalid provenance or expenses");
  const start=parse(archive.requestedStart),end=parse(archive.requestedEnd),expected=(end-start)/900;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start%900||end%900||expected<=0||expected>2976)throw Error("bad date range");
  const rows=[],seen=new Set(),times=new Set(),rejects={};
  for(const rec of archive.records){let r;try{r=normalize(rec);}catch(e){rejects[e.message]=(rejects[e.message]||0)+1;continue;}
   if(seen.has(r.ticker)||times.has(r.t)||r.t<=start||r.t>end)throw Error("duplicate/out of range");
   seen.add(r.ticker);times.add(r.t);rows.push(r);}
  rows.sort((a,b)=>a.t-b.t);
  const boundary=start+Math.floor(expected*.7)*900,train=rows.filter(r=>r.t<=boundary-3600),hold=rows.filter(r=>r.t>boundary);
  const trainExpected=(boundary-3600-start)/900,holdExpected=(end-boundary)/900;
  const quality={expected,valid:rows.length,coverage:rows.length/expected,rejects,trainWindows:train.length,trainExpected,holdoutWindows:hold.length,holdoutExpected:holdExpected};
  if(train.length<100||hold.length<100||train.length/trainExpected<.95||hold.length/holdExpected<.95)return {quality,blocker:"Insufficient chronological coverage",profitabilityVerified:false,liveTradingAllowed:false};
  const bins=fit(train),fns={noTrade:()=>null,alwaysNo:r=>order(r.signal,0),alwaysYes:r=>order(r.signal,1),favorite:r=>order(r.signal,Number(r.signal.mid>=.5)),momentum:r=>order(r.signal,r.signal.mid>r.prev.mid?1:r.signal.mid<r.prev.mid?0:null),reversal:r=>order(r.signal,r.signal.mid>r.prev.mid?0:r.signal.mid<r.prev.mid?1:null),calibratedEdge:r=>chooseEdge(r,predict(bins,r))};
  return {source:SOURCE,quality,trainThrough:iso(boundary-3600),holdoutStart:iso(boundary),holdoutEnd:iso(end),monthlyOperatingUsd:monthly,bins,holdout:Object.fromEntries(Object.entries(fns).map(([k,fn])=>[k,Object.fromEntries([0,1,3].map(s=>[s,simulate(hold,boundary,end,monthly,fn,s)]))])),profitabilityVerified:false,liveTradingAllowed:false,limitations:["Exploratory reuse of previously examined holdout; not fresh confirmation","Signal quote plus one cent sets fixed limit; next candle quote plus scenario slippage must be at or below limit; charge full limit","Candles cannot prove queue position, available depth, timestamp freshness or actual fill; no real orders","One-contract assumed 7% quadratic fee rounded up; not historical fee verification","Settlement availability assumed after one-hour purge; daily net excludes aggregate expenses"]};
 }
 function selftest(){
  let n=0;const ok=(x,m)=>{if(!x)throw Error(m);n++;};
  const t=1800000000, q=(b,a)=>({bid:b,ask:a,mid:(b+a)/20000});
  const r={ticker:"test",t:t+900,y:1,prev:q(4000,4200),signal:q(4900,5100),entry:q(4800,5000)};
  ok(order(r.signal,1).limit===52,"precommitted limit");
  ok(order(r.signal,0).limit===52,"NO derived from bid");
  ok(order(r.signal,1,.52)===null,"fee/edge gate");
  ok(order(r.signal,1,.8).side===1,"edge qualifies");
  ok(chooseEdge(r,.5)===null,"abstain");
  const dec=x=>{ok(!("entry" in x)&&!("y" in x),"no future fields");return order(x.signal,1);};
  const a=simulate([r],t,t+900,27,dec,1);ok(a.filled===1&&a.afterFeesUsd===.46&&a.feesUsd===.02,"charge limit, not better quote");
  const b=simulate([{...r,entry:q(5100,5300)}],t,t+900,27,dec,0);ok(b.submitted===1&&b.unfilled===1&&b.afterFeesUsd===0,"unfilled adverse move");
  const c=simulate([r],t,t+900,27,dec,3);ok(c.filled===0,"stress rejects fill");
  const d=simulate([{...r,y:0},{...r,t:t+1800,y:0}],t,t+1800,27,dec,1);ok(d.settledDrawdownUsd===1.08&&d.longestLosingStreak===2,"drawdown");
  ok(d.afterOverheadUsd<d.afterFeesUsd,"expenses");
  const rec=(i,y="yes")=>{const end=t+i*900,ticker="KXBTC15M-test-"+i;const c=(time,b,a)=>({end_period_ts:time,yes_bid:{close:b},yes_ask:{close:a}});return {ticker,market:{ticker,close_time:iso(end),open_time:iso(end-900),result:y,status:"finalized"},candles:[c(end-720,40,42),c(end-600,49,51),c(end-540,48,50),c(end,99,100)]};};
  const records=Array.from({length:400},(_,i)=>rec(i+1,i<280?"yes":"no")), archive={source:SOURCE,requestedStart:iso(t),requestedEnd:iso(t+400*900),records};
  const e=evaluate(archive,27);ok(e.quality.trainWindows===276&&e.quality.holdoutWindows===120,"purged split");
  const f=evaluate({...archive,records:records.map((r,i)=>i>=280?{...r,market:{...r.market,result:"yes"}}:r)},27);ok(JSON.stringify(e.bins)===JSON.stringify(f.bins),"holdout labels ignored");
  ok(e.holdout.calibratedEdge[1].submitted===f.holdout.calibratedEdge[1].submitted,"entries unaffected by outcomes");
  ok(e.holdout.calibratedEdge[1].afterFeesUsd<f.holdout.calibratedEdge[1].afterFeesUsd,"outcomes affect only P&L");
  ok(evaluate({...archive,records:records.slice(0,300)},27).blocker,"missing coverage");
  let rejected=false;try{evaluate({...archive,source:"spot"},27);}catch{rejected=true;}ok(rejected,"spot rejected");
  rejected=false;try{evaluate({...archive,records:[...records,records[0]]},27);}catch{rejected=true;}ok(rejected,"duplicates rejected");
  return n;
 }
 return {evaluate,selftest};
}
import {readFileSync,writeFileSync} from 'node:fs';
const e=engine();if(process.argv[2]==='test')console.log(JSON.stringify({assertionsPassed:e.selftest()}));else {const raw=JSON.parse(readFileSync(process.argv[2],'utf8'));const monthly=Number(JSON.parse(readFileSync('operating_costs.json','utf8')).total);const r=e.evaluate(raw,monthly);const json=JSON.stringify(r,null,2)+'\n';writeFileSync(process.argv[3]||'execution_audit.json',json);console.log(json);if(r.blocker)process.exitCode=2;}
