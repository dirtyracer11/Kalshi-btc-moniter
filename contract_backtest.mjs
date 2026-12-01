// Paper-only historical contract baseline; no network, credentials, or order code.
function price(q) {
  if (!q || typeof q !== "object") throw Error("missing quote");
  if (q.close_dollars != null) {
    const s=String(q.close_dollars);
    if (!/^(?:0(?:\.\d{1,4})?|1(?:\.0{1,4})?)$/.test(s)) throw Error("invalid dollar quote");
    return Math.round(Number(s)*10000);
  }
  if (Number.isInteger(q.close) && q.close>=0 && q.close<=100) return q.close*100;
  throw Error("unknown quote units");
}

function normalize(record) {
  const m=record.market;
  if (!m || typeof m.ticker!=="string" || !m.ticker.startsWith("KXBTC15M-") || record.ticker!==m.ticker || !["yes","no"].includes(m.result) || !["settled","finalized"].includes(m.status) || m.is_provisional===true) throw Error("not a finalized binary BTC contract");
  const end=Date.parse(m.close_time)/1000, open=Date.parse(m.open_time)/1000;
  if (!Number.isInteger(end) || end%900!==0 || !Number.isInteger(open) || open>end-780) throw Error("invalid window");
  const quoteAt=t=>{
    const rows=record.candles.filter(x=>x.end_period_ts===t);
    if(rows.length!==1)throw Error("missing or duplicate pre-close candle");
    const bid=price(rows[0].yes_bid),ask=price(rows[0].yes_ask);
    if(bid>ask)throw Error("crossed quote");
    return {bid,ask,mid2:bid+ask};
  };
  const a=quoteAt(end-720),b=quoteAt(end-600),c=quoteAt(end-540);
  return {ticker:m.ticker,end,prev:a.mid2,signal:b.mid2,bid:c.bid,ask:c.ask,yes:Number(m.result==="yes")};
}

function evaluate(archive, monthly) {
  if(!Number.isFinite(monthly)||monthly<0||!Array.isArray(archive.records))throw Error("invalid inputs");
  const rows=[],rejections={},tickers=new Set(),ends=new Set();
  for(const rec of archive.records){
    try{
      const r=normalize(rec);
      if(tickers.has(r.ticker)||ends.has(r.end))throw Error("duplicate contract or close");
      tickers.add(r.ticker);ends.add(r.end);rows.push(r);
    }catch(e){
      if(e.message==="duplicate contract or close")throw e;
      rejections[e.message]=(rejections[e.message]||0)+1;
    }
  }
  rows.sort((a,b)=>a.end-b.end);
  const quality={input:archive.records.length,valid:rows.length,rejections,collectionErrors:Array.isArray(archive.errors)?archive.errors.length:null};
  const assumptions={source:"Historical Kalshi KXBTC15M settlement and quoted bid/ask candles, not spot proxy",contractSize:1,fee:"Conservative standard fee assumption, ceil(0.07*p*(1-p)*100) cents per entry; not historically verified",execution:"One minute after signal, use YES ask or 1-YES bid, round price up to cent and add assumed slippage. No depth or fill guarantee.",overhead:"Prorated $monthly over elapsed calendar time, 365.2425 days/year",profitabilityVerified:false,liveTradingAllowed:false};
  if(rows.length<20)return {quality,assumptions,blocker:"Fewer than 20 usable windows",holdout:null};
  // Charge overhead and count coverage across the entire requested interval, including missing edge windows.
  const hasRange=archive.requestedStart!==undefined||archive.requestedEnd!==undefined;
  const start=hasRange?Date.parse(archive.requestedStart)/1000:rows[0].end-900;
  const finish=hasRange?Date.parse(archive.requestedEnd)/1000:rows.at(-1).end;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(finish)||start%900||finish%900||finish<=start||rows.some(r=>r.end<=start||r.end>finish))throw Error("Invalid requested coverage range");
  quality.requestedRangeVerified=hasRange;
  quality.expectedWindows=(finish-start)/900;
  quality.fullCoverage=rows.length/quality.expectedWindows;
  const boundary=start+Math.floor((finish-start)/900*.7)*900;
  const dev=rows.filter(r=>r.end<=boundary),hold=rows.filter(r=>r.end>boundary);
  if(dev.length<10||hold.length<5)return {quality,assumptions,blocker:"Insufficient chronological partitions",holdout:null};
  const strategies={alwaysYes:r=>1,alwaysNo:r=>0,marketFavorite:r=>r.signal>=10000?1:0,quoteMomentum:r=>Math.sign(r.signal-r.prev)===0?null:Number(r.signal>r.prev),quoteReversal:r=>Math.sign(r.signal-r.prev)===0?null:Number(r.signal<r.prev),noTrade:r=>null};
  const partition=(rs,from,to)=>{
    const days=(to-from)/86400,overhead=monthly*12*days/365.2425;
    const expected=(to-from)/900;
    const results={};
    for(const [name,fn] of Object.entries(strategies)){
      results[name]={};
      for(const slip of [0,1,3]){
        let gross=0,fees=0,spent=0,wins=0,net=0,peak=0,dd=0,streak=0,longest=0,n=0,skipped=0;
        for(const r of rs){
          const side=fn(r);
          if(side===null){skipped++;continue;}
          const p=Math.ceil((side===1?r.ask:10000-r.bid)/100)+slip;
          if(p<=0||p>=100){skipped++;continue;}
          const f=Math.ceil(7*p*(100-p)/10000),win=Number(side===r.yes),g=100*win-p;
          n++;wins+=win;gross+=g;fees+=f;spent+=p+f;net+=g-f;
          peak=Math.max(peak,net);dd=Math.max(dd,peak-net);
          streak=g-f<0?streak+1:0;longest=Math.max(longest,streak);
        }
        results[name][slip]={trades:n,skipped,wins,accuracy:n?wins/n:null,grossUsd:gross/100,feesUsd:fees/100,afterFeesUsd:net/100,afterOverheadUsd:Math.round((net/100-overhead)*100)/100,roiAfterFees:spent?net/spent:null,settledDrawdownUsd:dd/100,longestLosingStreak:longest};
      }
    }
    return {start:new Date(from*1000).toISOString(),end:new Date(to*1000).toISOString(),days,expectedWindows:expected,validWindows:rs.length,coverage:rs.length/expected,operatingCostUsd:Math.round(overhead*100)/100,results};
  };
  return {quality,assumptions,development:partition(dev,start,boundary),holdout:partition(hold,boundary,finish)};
}

function selftest(){
  let n=0;const check=(x,msg)=>{if(!x)throw Error(msg);n++;};
  const end=1800000000;
  const c=(t,b,a)=>({end_period_ts:t,yes_bid:{close_dollars:b},yes_ask:{close_dollars:a}});
  const rec=(i,result="yes")=>{
    const t=end+i*900,ticker="KXBTC15M-test-"+i;
    return {ticker,market:{ticker,status:"finalized",result,open_time:new Date((t-900)*1000).toISOString(),close_time:new Date(t*1000).toISOString()},candles:[c(t-720,"0.40","0.42"),c(t-600,"0.50","0.52"),c(t-540,"0.55","0.57"),c(t,"0.99","1.00")]};
  };
  const a=rec(0);
  check(normalize(a).ask===5700,"normalize");
  check(price({close:57})===5700,"legacy cents");
  check(price({close_dollars:"0.5701"})===5701,"subpenny");
  check(JSON.stringify(normalize(a))===JSON.stringify(normalize({...a,candles:a.candles.slice(0,3)})),"future data ignored");
  const rejects=(r)=>{try{normalize(r);return false;}catch{return true;}};
  check(rejects({...a,candles:a.candles.slice(1)}),"missing candle");
  check(rejects({...a,candles:[...a.candles,a.candles[0]]}),"duplicate candle");
  check(rejects({...a,market:{...a.market,is_provisional:true}}),"provisional");
  check(rejects({...a,market:{...a.market,status:"open"}}),"open status");
  check(rejects({...a,candles:[...a.candles.slice(0,2),c(end-540,"0.90","0.10")]}),"crossed");
  const records=Array.from({length:30},(_,i)=>rec(i,i%2?"no":"yes"));
  const r=evaluate({records:[...records].reverse(),errors:[]},27);
  check(r.development.validWindows===21 && r.holdout.validWindows===9,"chronological split");
  check(r.development.end===r.holdout.start,"partition no overlap");
  const yes=r.holdout.results.alwaysYes[0];
  check(yes.trades===9 && yes.wins===4 && yes.feesUsd===.18 && yes.afterFeesUsd===-1.31,"YES accounting");
  const no=r.holdout.results.alwaysNo[0];
  check(no.wins===5 && no.afterFeesUsd===.77,"NO complement accounting");
  check(r.holdout.results.alwaysYes[3].afterFeesUsd<yes.afterFeesUsd,"slippage stress");
  check(r.holdout.results.noTrade[0].afterOverheadUsd<0,"overhead even without entries");
  check(yes.settledDrawdownUsd>0 && yes.longestLosingStreak===1,"drawdown/streak");
  check(evaluate({records:[a]},27).holdout===null,"small sample refuses");
  try{evaluate({records:[...records,a]},27);throw Error("not rejected");}catch(e){check(e.message==="duplicate contract or close","duplicate contract");}
  check(evaluate({records:records.filter((_,i)=>i!==25)},27).holdout.coverage<1,"gap coverage");
  const requested={records,requestedStart:new Date((end-1800)*1000).toISOString(),requestedEnd:new Date((end+31*900)*1000).toISOString()};
  const expanded=evaluate(requested,27);
  check(expanded.quality.expectedWindows===33 && expanded.quality.fullCoverage===30/33,"missing edge coverage");
  check(expanded.development.start===requested.requestedStart && expanded.holdout.end===requested.requestedEnd,"requested time bounds retained");
  try{evaluate({...requested,requestedStart:new Date(end*1000).toISOString()},27);throw Error("not rejected");}catch(e){check(e.message==="Invalid requested coverage range","out-of-range observation");}
  return n;
}

import {readFileSync,writeFileSync} from "node:fs";
if(process.argv[2]==="test") console.log(JSON.stringify({syntheticTestsPassed:selftest()}));
else {
  const archive=JSON.parse(readFileSync(process.argv[2]||"contract_prices.json","utf8"));
  const costs=JSON.parse(readFileSync("operating_costs.json","utf8"));
  const report=evaluate(archive,Number(costs.total));
  writeFileSync(process.argv[3]||"contract_backtest_report.json",JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify(report,null,2));
  if(!report.holdout)process.exitCode=2;
}
