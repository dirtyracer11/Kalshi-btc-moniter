// Read-only independent audit of sized paper fills against the selected raw book.
// Accounts are alternative experiments, not shared simultaneous liquidity.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const integer=Number.isSafeInteger;
function fillIssues(w,e){
 const issues=[],q=w.execution,side=e.side,ask=q?.asks?.[side];
 const fail=m=>issues.push(m);
 if(!['yes','no'].includes(side)||q?.status!=='ok'||!integer(ask)||ask<1||ask>=99)return ['invalid execution quote'];
 // Old records predate the agreement flag; modern retry evidence must carry it.
 if(q.sideAgrees?.[side]===false||(q.quoteSampling&&q.sideAgrees?.[side]!==true))fail('selected side agreement missing or false');
 const b=q.depthEvidence?.bids?.[side==='yes'?'no':'yes'];
 const multiplier=b?.bidMultiplier??q.depthEvidence?.bidMultiplier;
 if(!Array.isArray(b?.levels)||!['orderbook','orderbook_fp'].includes(b.source)||multiplier!==(b.source==='orderbook_fp'?100:1))return ['invalid raw book'];
 const rows=[],seen=new Set();
 for(const r of b.levels){
  if(!Array.isArray(r)||r.length!==2||r.some(v=>!(typeof v==='number'?Number.isFinite(v)&&v>=0:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(Number(v)))))return ['invalid raw level'];
  const bid=Number(r[0])*multiplier,size=Number(r[1]),key=bid.toFixed(8);
  if(bid<0||bid>100||size<0||seen.has(key))return ['invalid or duplicate raw level'];
  seen.add(key);if(size>0)rows.push({ask:Math.ceil(100-bid-1e-8),size,used:false});
 }
 if(!rows.length||Math.abs(Math.min(...rows.map(r=>r.ask))-ask)>1)fail('quote/book mismatch');
 if(!Array.isArray(e.fills)||!e.fills.length)return [...issues,'missing fills'];
 if(!integer(e.budgetCents)||e.budgetCents<1)fail('invalid budget');
 if(e.limitCents!==null&&(!integer(e.limitCents)||e.limitCents<1||e.limitCents>99))fail('invalid price limit');
 // Independently replay the cheapest-first walk with an integer binary search.
 // A feasible fill is not necessarily the fill implied by the recorded policy.
 if(integer(e.budgetCents)&&e.budgetCents>0&&(e.limitCents===null||integer(e.limitCents))){
  let left=e.budgetCents;const expected=[];
  for(const row of [...rows].sort((a,b)=>a.ask-b.ask)){
   const p=Math.max(ask,row.ask)+1;
   if(p>=100||p>Math.min(ask+2,e.limitCents??99))continue;
   let lo=0,hi=Math.min(Math.floor(row.size/10+1e-9),Math.floor(left/p));
   while(lo<hi){const mid=lo+Math.ceil((hi-lo)/2);if(mid*p+Math.ceil(7*mid*p*(100-p)/10000)<=left)lo=mid;else hi=mid-1;}
   if(lo>0){const fee=Math.ceil(7*lo*p*(100-p)/10000);expected.push([row.ask,row.size,lo,p,fee]);left-=lo*p+fee;}
  }
  const actual=e.fills.map(f=>[f?.bookAskCents,f?.displayedQuantity,f?.quantity,f?.priceCents,f?.feeCents]);
  if(JSON.stringify(expected)!==JSON.stringify(actual))fail('cheapest-first fill replay mismatch');
 }
 let quantity=0,principal=0,fees=0;
 for(const f of e.fills){
  if(!f||!integer(f.quantity)||f.quantity<=0||!integer(f.bookAskCents)||!integer(f.priceCents)||f.priceCents<1||f.priceCents>=100||!integer(f.feeCents)||f.feeCents<0){fail('invalid fill amounts');continue;}
  const row=rows.find(r=>!r.used&&r.ask===f.bookAskCents&&r.size===f.displayedQuantity);
  if(!row)fail('raw level missing or reused');
  else {row.used=true;if(f.quantity>Math.floor(row.size/10+1e-9))fail('displayed liquidity exceeded');}
  if(f.priceCents!==Math.max(ask,f.bookAskCents)+1||f.priceCents>Math.min(ask+2,e.limitCents??99))fail('execution price or slippage mismatch');
  if(f.feeCents!==Math.ceil(7*f.quantity*f.priceCents*(100-f.priceCents)/10000))fail('fee mismatch');
  quantity+=f.quantity;principal+=f.quantity*f.priceCents;fees+=f.feeCents;
 }
 if(![quantity,principal,fees].every(integer)||quantity!==e.quantity||principal!==e.principalCents||fees!==e.feeCents)fail('fill totals mismatch');
 if(principal+fees>e.budgetCents)fail('budget exceeded');
 return issues;
}
function chronologyIssues(w,e){
 const q=w.execution,issues=[];
 if(![w.signal,w.close,w.predictionObservedAt,q?.quoteAt,q?.bookAt,e.entryAt].every(integer)||
    w.close!==w.signal+600||w.predictionObservedAt<w.signal||w.predictionObservedAt>w.signal+240||
    q.quoteAt<w.predictionObservedAt||q.bookAt<q.quoteAt||q.bookAt-q.quoteAt>30||
    e.entryAt!==q.bookAt||e.entryAt>w.signal+240)issues.push('entry chronology mismatch');
 if(e.state==='settled'){
  const win=e.side===w.outcome;
  if(!['yes','no'].includes(w.outcome)||!integer(w.settledAt)||w.settledAt<w.close||
     e.settledAt!==w.settledAt||e.win!==win||e.payoutCents!==(win?100*e.quantity:0)||
     e.netCents!==e.payoutCents-e.principalCents-e.feeCents)issues.push('settlement mismatch');
 }else if(e.state==='pending'&&(w.outcome!=null||w.settledAt!=null||e.win!=null||e.settledAt!=null||e.payoutCents!=null||e.netCents!=null))issues.push('pending position has settlement evidence');
 return issues;
}
export function auditSizedFills(d){
 const report={accounts:0,positions:0,fillRows:0,issues:[]};
 for(const key of ['bankrollResearch500Sized','bankrollResearch5000Sized','bankrollResearchLargeTicket']){
  const b=d[key];if(b?.paperOnly!==true||!b.windows||!b.accounts){report.issues.push({key,message:'missing paper account group'});continue;}
  for(const name of ['directional','moderate','conservative']){
   report.accounts++;let contracts=0;
   for(const [ticker,w] of Object.entries(b.windows)){
    const e=w.entries?.[name];if(!['settled','pending'].includes(e?.state))continue;
    report.positions++;report.fillRows+=Array.isArray(e.fills)?e.fills.length:0;contracts+=e.quantity;
    for(const message of [...fillIssues(w,e),...chronologyIssues(w,e)])report.issues.push({key,name,ticker,message});
   }
   if(!integer(contracts)||contracts!==b.accounts[name]?.contracts)report.issues.push({key,name,message:'account contract total mismatch'});
  }
 }
 return report;
}
export function testSizedFills(){
 let n=0;const ok=x=>{if(!x)throw Error('sized fill audit assertion '+(n+1));n++;};
 const w={execution:{status:'ok',asks:{yes:40},depthEvidence:{bids:{no:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.60','100']]}}}}};
 const e={side:'yes',budgetCents:500,limitCents:null,quantity:10,principalCents:410,feeCents:17,fills:[{bookAskCents:40,displayedQuantity:100,quantity:10,priceCents:41,feeCents:17}]};
 const bad=(changes,msg)=>fillIssues(w,{...e,...changes}).includes(msg);
 ok(fillIssues(w,e).length===0);
 ok(fillIssues({...w,execution:{...w.execution,quoteSampling:{},sideAgrees:{yes:true}}},e).length===0);
 ok(fillIssues({...w,execution:{...w.execution,quoteSampling:{}}},e).includes('selected side agreement missing or false'));
 ok(fillIssues({...w,execution:{...w.execution,sideAgrees:{yes:false}}},e).includes('selected side agreement missing or false'));
 ok(bad({budgetCents:426},'budget exceeded'));
 ok(bad({quantity:11},'fill totals mismatch'));
 ok(bad({limitCents:40},'execution price or slippage mismatch'));
 ok(bad({fills:[{...e.fills[0],quantity:11}]},'displayed liquidity exceeded'));
 ok(bad({fills:[{...e.fills[0],displayedQuantity:101}]},'raw level missing or reused'));
 ok(bad({fills:[...e.fills,...e.fills]},'raw level missing or reused'));
 ok(bad({fills:[{...e.fills[0],feeCents:16}]},'fee mismatch'));
 ok(bad({fills:[{...e.fills[0],priceCents:42}]},'execution price or slippage mismatch'));
 ok(bad({fills:[]},'missing fills'));
 // Do not coerce hexadecimal, signed, exponential or padded raw book fields.
 for(const value of ['0x64','1e2',' 100','+100']){
  const malformed={...w,execution:{...w.execution,depthEvidence:{bids:{no:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.60',value]]}}}}};
  ok(fillIssues(malformed,e).includes('invalid raw level'));
 }
 const malformedPrice={...w,execution:{...w.execution,depthEvidence:{bids:{no:{source:'orderbook_fp',bidMultiplier:100,levels:[['6e-1','100']]}}}}};
 ok(fillIssues(malformedPrice,e).includes('invalid raw level'));
 const tw={...w,signal:1000,close:1600,predictionObservedAt:1001,execution:{...w.execution,quoteAt:1002,bookAt:1003},outcome:'yes',settledAt:1601};
 const te={...e,state:'settled',entryAt:1003,settledAt:1601,win:true,payoutCents:1000,netCents:573};
 ok(chronologyIssues(tw,te).length===0);
 ok(chronologyIssues(tw,{...te,entryAt:1004}).includes('entry chronology mismatch'));
 ok(chronologyIssues({...tw,execution:{...tw.execution,bookAt:1033}},{...te,entryAt:1033}).includes('entry chronology mismatch'));
 ok(chronologyIssues({...tw,execution:{...tw.execution,quoteAt:1240,bookAt:1241}},{...te,entryAt:1241}).includes('entry chronology mismatch'));
 ok(chronologyIssues(tw,{...te,payoutCents:999}).includes('settlement mismatch'));
 ok(chronologyIssues(tw,{...te,netCents:574}).includes('settlement mismatch'));
 ok(chronologyIssues({...tw,settledAt:1599},{...te,settledAt:1599}).includes('settlement mismatch'));
 ok(chronologyIssues({...tw,outcome:'no'},{...te,win:false,payoutCents:0,netCents:-427}).length===0);
 ok(chronologyIssues(tw,{...te,state:'pending'}).includes('pending position has settlement evidence'));
 ok(chronologyIssues({...tw,outcome:undefined,settledAt:undefined},{...e,state:'pending',entryAt:1003}).length===0);
 const pw={...tw,outcome:undefined,settledAt:undefined},pe={...e,state:'pending',entryAt:1003};
 ok(chronologyIssues(pw,{...pe,win:false}).includes('pending position has settlement evidence'));
 ok(chronologyIssues({...pw,settledAt:1601},pe).includes('pending position has settlement evidence'));
 ok(chronologyIssues({...pw,outcome:''},pe).includes('pending position has settlement evidence'));
 // A partial fill can satisfy cash and depth constraints but still violate sizing policy.
 ok(bad({quantity:9,principalCents:369,feeCents:16,fills:[{...e.fills[0],quantity:9,feeCents:16}]},'cheapest-first fill replay mismatch'));
 const multi={execution:{status:'ok',asks:{yes:40},depthEvidence:{bids:{no:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.59','100'],['0.60','50']]}}}}};
 const best={...e,budgetCents:430,quantity:10,principalCents:415,feeCents:18,fills:[{bookAskCents:40,displayedQuantity:50,quantity:5,priceCents:41,feeCents:9},{bookAskCents:41,displayedQuantity:100,quantity:5,priceCents:42,feeCents:9}]};
 // 430 cents fits only four contracts at the second level, after fees.
 const correct={...best,quantity:9,principalCents:373,feeCents:16,fills:[best.fills[0],{...best.fills[1],quantity:4,feeCents:7}]};
 ok(fillIssues(multi,correct).length===0);
 ok(fillIssues(multi,{...correct,fills:[...correct.fills].reverse()}).includes('cheapest-first fill replay mismatch'));
 ok(fillIssues(multi,{...correct,quantity:9,principalCents:378,feeCents:16,fills:[{...best.fills[1],quantity:9,feeCents:16}]}).includes('cheapest-first fill replay mismatch'));
 const before=JSON.stringify({w,e});fillIssues(w,e);ok(JSON.stringify({w,e})===before);
 return n;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.includes('--test'))console.log(JSON.stringify({sizedFillAuditAssertions:testSizedFills()}));
 else {const d=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));const report=auditSizedFills(d);console.log(JSON.stringify(report,null,2));if(report.issues.length||!report.positions)process.exitCode=1;}
}
