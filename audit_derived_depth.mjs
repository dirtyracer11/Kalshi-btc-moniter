// Independent read-only consistency check of derived REST quote/depth evidence.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
function derivedDepthIssues(s){
 const issues=[];
 const bestBidCents={};
 // JSON numeric fields and plain unsigned decimal strings only; do not
 // coerce hexadecimal, exponents, signs or whitespace into raw evidence.
 const numeric=v=>typeof v==='number'?Number.isFinite(v)&&v>=0:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(Number(v));
 const requested=s.depthEvidence?.requestedDepth;
 const validRequest=Number.isSafeInteger(requested)&&requested>0;
 if(!validRequest)issues.push('invalid requested depth');
 for(const side of ['yes','no']){
  const raw=s.rawAsks?.[side],ask=s.asks?.[side];
  if(typeof raw!=='number'||!Number.isFinite(raw)||raw<0||raw>1||ask!==Math.ceil(raw*100-1e-9)){issues.push('invalid normalized quote: '+side);continue;}
  const original=s.rawMarketAsks?.[side];
  // Original capture does not distinguish dollar vs legacy cent ask fields.
  if(!numeric(original)||!(Math.abs(Number(original)-raw)<1e-10||Math.abs(Number(original)/100-raw)<1e-10))issues.push('raw quote does not match normalized quote: '+side);
  const b=s.depthEvidence?.bids?.[side==='yes'?'no':'yes'];
  if(!b||!Array.isArray(b.levels)||!['orderbook','orderbook_fp'].includes(b.source)||b.bidMultiplier!==(b.source==='orderbook_fp'?100:1)){issues.push('missing valid raw book: '+side);continue;}
  if(validRequest&&b.levels.length>requested)issues.push('raw book exceeds requested depth: '+side);
  if(b.levels.some(row=>!Array.isArray(row)||row.length!==2||!row.every(numeric)||Number(row[0])*b.bidMultiplier<0||Number(row[0])*b.bidMultiplier>100||Number(row[1])<0)){issues.push('invalid raw book level: '+side);continue;}
  // Never aggregate repeated normalized bid prices as independent liquidity.
  const prices=b.levels.map(row=>(Number(row[0])*b.bidMultiplier).toFixed(8));
  if(new Set(prices).size!==prices.length){issues.push('duplicate raw book price: '+side);continue;}
  bestBidCents[side==='yes'?'no':'yes']=Math.max(-Infinity,...b.levels.filter(row=>Number(row[1])>0).map(row=>Number(row[0])*b.bidMultiplier));
  const rows=b.levels.filter(row=>Number(row[1])>0).map(row=>({ask:Math.ceil(100-Number(row[0])*b.bidMultiplier-1e-8),size:Number(row[1])}));
  const best=Math.min(...rows.map(r=>r.ask)),gap=Number.isFinite(best)?ask-best:null,agrees=gap!==null&&Math.abs(gap)<=1;
  const depth=agrees?rows.filter(r=>r.ask<=ask).reduce((n,r)=>n+r.size,0):0;
  if(s.askGapCents?.[side]!==gap)issues.push('derived ask gap mismatch: '+side);
  if(s.sideAgrees?.[side]!==agrees)issues.push('derived side agreement mismatch: '+side);
  if(typeof s.depth?.[side]!=='number'||!Number.isFinite(s.depth[side])||Math.abs(s.depth[side]-depth)>1e-8)issues.push('derived visible depth mismatch: '+side);
 }
 // The optional aggregate legacy multiplier is valid only for uniform books.
 const bids=s.depthEvidence?.bids;
 const multipliers=['yes','no'].map(side=>bids?.[side]?.bidMultiplier);
 if(multipliers.every(v=>v===1||v===100)){
  const uniform=multipliers[0]===multipliers[1];
  const aggregate=s.depthEvidence?.bidMultiplier;
  if(uniform?aggregate!==multipliers[0]:Object.hasOwn(s.depthEvidence,'bidMultiplier'))issues.push('inconsistent aggregate book multiplier');
 }
 // A YES bid plus a NO bid above par implies a crossed binary book.
 // Ignore empty/zero-size levels and allow an exactly locked book.
 if(Number.isFinite(bestBidCents.yes)&&Number.isFinite(bestBidCents.no)&&bestBidCents.yes+bestBidCents.no>100+1e-8)issues.push('crossed raw binary book');
 return issues;
}
export function auditDerivedDepth(windows){
 const report={checked:0,issues:[]};
 for(const [ticker,w] of Object.entries(windows)){
  if(w?.close<1796499000)continue;
  const attempts=w?.execution?.quoteSampling?.attempts;
  if(!Array.isArray(attempts))continue; // Trail structure is checked by audit_retry_evidence.
  for(const [attempt,a] of attempts.entries()){
   if(a?.status!=='ok')continue;
   report.checked++;
   for(const message of a.snapshot?derivedDepthIssues(a.snapshot):['missing raw snapshot'])report.issues.push({ticker,attempt,message});
  }
 }
 return report;
}
export function testDerivedDepth(){
 let n=0;const ok=x=>{if(!x)throw Error('derived depth assertion '+(n+1));n++;};
 const s={rawMarketAsks:{yes:'0.4100',no:60},rawAsks:{yes:.41,no:.60},asks:{yes:41,no:60},depthEvidence:{requestedDepth:10,bids:{yes:{source:'orderbook',bidMultiplier:1,levels:[[40,8]]},no:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.60','2.5'],['0.59','3.25'],['0.58','10']]}}},askGapCents:{yes:1,no:0},sideAgrees:{yes:true,no:true},depth:{yes:5.75,no:8}};
 const bad=(field,value,msg)=>derivedDepthIssues({...s,[field]:value}).some(v=>v.includes(msg));
 ok(derivedDepthIssues(s).length===0);
 ok(bad('asks',{yes:40,no:60},'invalid normalized quote: yes'));
 ok(bad('rawMarketAsks',{yes:'0.42',no:60},'raw quote does not match'));
 ok(bad('askGapCents',{yes:0,no:0},'derived ask gap mismatch'));
 ok(bad('sideAgrees',{yes:false,no:true},'derived side agreement mismatch'));
 ok(bad('depth',{yes:15.75,no:8},'derived visible depth mismatch'));
 ok(bad('depth',{yes:null,no:8},'derived visible depth mismatch'));
 ok(bad('depthEvidence',{bids:{}},'missing valid raw book'));
 const empty={...s,depthEvidence:{requestedDepth:10,bids:{...s.depthEvidence.bids,no:{...s.depthEvidence.bids.no,levels:[]}}},askGapCents:{yes:null,no:0},sideAgrees:{yes:false,no:true},depth:{yes:0,no:8}};
 ok(derivedDepthIssues(empty).length===0);
 ok(auditDerivedDepth({T:{close:1796500000,execution:{quoteSampling:{attempts:[{status:'ok',snapshot:s},{status:'ok',snapshot:null},{status:'stale_or_late',snapshot:s}]}}}}).issues.length===1);
 const duplicateFp={...s,depthEvidence:{requestedDepth:10,bids:{...s.depthEvidence.bids,no:{...s.depthEvidence.bids.no,levels:[['0.60','2.5'],['0.6000','3.25']]}}},depth:{yes:5.75,no:8}};
 ok(derivedDepthIssues(duplicateFp).includes('duplicate raw book price: yes'));
 const duplicateLegacy={...s,depthEvidence:{requestedDepth:10,bids:{...s.depthEvidence.bids,yes:{...s.depthEvidence.bids.yes,levels:[[40,8],['40.0',0]]}}}};
 ok(derivedDepthIssues(duplicateLegacy).includes('duplicate raw book price: no'));
 for(const requestedDepth of [undefined,0,-1,1.5,'10',Infinity])ok(derivedDepthIssues({...s,depthEvidence:{...s.depthEvidence,requestedDepth}}).includes('invalid requested depth'));
 ok(derivedDepthIssues({...s,depthEvidence:{...s.depthEvidence,requestedDepth:2}}).includes('raw book exceeds requested depth: yes'));
 ok(derivedDepthIssues({...s,depthEvidence:{...s.depthEvidence,requestedDepth:3}}).length===0);
 const crossed={...s,depthEvidence:{...s.depthEvidence,bids:{...s.depthEvidence.bids,yes:{...s.depthEvidence.bids.yes,levels:[[41,8]]}}},askGapCents:{yes:1,no:1}};
 ok(derivedDepthIssues(crossed).length===1&&derivedDepthIssues(crossed)[0]==='crossed raw binary book');
 const zeroSize={...s,depthEvidence:{...s.depthEvidence,bids:{...s.depthEvidence.bids,yes:{...s.depthEvidence.bids.yes,levels:[[41,0],[40,8]]}}}};
 ok(derivedDepthIssues(zeroSize).length===0);
 const uniform={...s,depthEvidence:{...s.depthEvidence,bidMultiplier:100,bids:{...s.depthEvidence.bids,yes:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.40','8']]}}}};
 ok(derivedDepthIssues(uniform).length===0);
 ok(derivedDepthIssues({...uniform,depthEvidence:{...uniform.depthEvidence,bidMultiplier:1}}).includes('inconsistent aggregate book multiplier'));
 const missing={...uniform,depthEvidence:{...uniform.depthEvidence}};delete missing.depthEvidence.bidMultiplier;
 ok(derivedDepthIssues(missing).includes('inconsistent aggregate book multiplier'));
 ok(derivedDepthIssues({...s,depthEvidence:{...s.depthEvidence,bidMultiplier:100}}).includes('inconsistent aggregate book multiplier'));
 for(const value of ['0x29','4.1e-1',' 0.41','+0.41'])ok(bad('rawMarketAsks',{yes:value,no:60},'raw quote does not match'));
 for(const value of ['0x8','8e0',' 8','+8']){
  const malformed={...s,depthEvidence:{...s.depthEvidence,bids:{...s.depthEvidence.bids,yes:{...s.depthEvidence.bids.yes,levels:[[40,value]]}}}};
  ok(derivedDepthIssues(malformed).includes('invalid raw book level: no'));
 }
 return n;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.includes('--test'))console.log(JSON.stringify({derivedDepthAssertions:testDerivedDepth()}));
 else {const ledger=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));const report=auditDerivedDepth(ledger.bankrollResearch500Sized.windows);console.log(JSON.stringify(report,null,2));if(report.issues.length||!report.checked)process.exitCode=1;}
}
