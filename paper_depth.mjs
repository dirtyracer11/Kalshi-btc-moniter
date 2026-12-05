// Public order books list bids. Opposite bids imply the executable asks.
export function readDepth(asks,book) {
 const depthEvidence={requestedDepth:10,bids:{}},depth={},sideAgrees={},askGapCents={};
 for(const side of ['yes','no']){
  const opposite=side==='yes'?'no':'yes';
  const fp=book.orderbook_fp?.[opposite+'_dollars'], legacy=book.orderbook?.[opposite];
  const source=fp!=null?'orderbook_fp':legacy!=null?'orderbook':'absent';
  const levels=fp??legacy??[], bidMultiplier=source==='orderbook_fp'?100:1;
  depthEvidence.bids[opposite]={source,levels,bidMultiplier};
  const seen=new Set(), levelsAtAsk=[];
  let valid=Array.isArray(levels);
  for(const row of valid?levels:[]){
   if(!Array.isArray(row)||row.length!==2||row.some(v=>!['string','number'].includes(typeof v)||String(v).trim()==='')){valid=false;break;}
   const bid=Number(row[0])*bidMultiplier,size=Number(row[1]),key=bid.toFixed(8);
   if(!Number.isFinite(bid)||bid<0||bid>100||!Number.isFinite(size)||size<0||seen.has(key)){valid=false;break;}
   seen.add(key);
   if(size>0)levelsAtAsk.push({price:Math.ceil(100-bid-1e-8),size});
  }
  const best=Math.min(...levelsAtAsk.map(x=>x.price));
  askGapCents[side]=valid&&Number.isFinite(best)&&Number.isInteger(asks[side])?asks[side]-best:null;
  // One-contract controls require visible depth at the actual simulated ask.
  sideAgrees[side]=valid&&Number.isInteger(asks[side])&&Math.abs(best-asks[side])<=1;
  depth[side]=sideAgrees[side]?levelsAtAsk.reduce((n,x)=>n+(x.price<=asks[side]?x.size:0),0):0;
 }
 const formats=new Set(Object.values(depthEvidence.bids).filter(x=>x.source!=='absent').map(x=>x.bidMultiplier));
 if(formats.size===1)depthEvidence.bidMultiplier=[...formats][0]; // Legacy audit tools.
 return {depthEvidence,depth,sideAgrees,askGapCents};
}

// Retry whole snapshots, never combining a quote from one attempt with depth
// from another. Choose by data quality alone, not price or model outcome.
export async function samplePaperQuote({read,clock,wait,deadlineMs}){
 const retryDelays=[0,1250,2750], attempts=[];
 let best=null,bestCount=-1;
 for(const delay of retryDelays){
  // Leave five seconds for the separate fail-closed entry gate.
  if(clock()+delay+5000>=deadlineMs)break;
  if(delay)await wait(delay);
  if(clock()+5000>=deadlineMs)break;
  try{
   const q=await read();
   const usable=q.status==='ok'&&Number.isInteger(q.quoteAt)&&Number.isInteger(q.bookAt)
    &&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&clock()+5000<deadlineMs;
   const count=usable?['yes','no'].filter(s=>q.sideAgrees?.[s]===true).length:-1;
   attempts.push({status:usable?'ok':q.status==='ok'?'stale_or_late':q.status,quoteAt:q.quoteAt,bookAt:q.bookAt,sideAgrees:q.sideAgrees,askGapCents:q.askGapCents,snapshot:structuredClone(q)});
   if(q.status==='not_active'){best=q;break;}
   if(!best||count>bestCount){best=usable||q.status!=='ok'?q:null;bestCount=count;}
   if(count===2)break;
  }catch(e){
   attempts.push({status:'error',error:String(e)});
   // The public getter manages per-host rate-limit backoff.
   if(e.rateLimited||/HTTP 429/.test(String(e)))break;
  }
 }
 return {...(best??{status:attempts.length?'error':'deadline'}),quoteSampling:{attempts}};
}
