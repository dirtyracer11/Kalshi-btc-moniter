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
  const rawDecimal=v=>typeof v==='number'?Number.isFinite(v)&&v>=0:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(Number(v));
  let valid=Array.isArray(levels);
  for(const row of valid?levels:[]){
   if(!Array.isArray(row)||row.length!==2||row.some(v=>!rawDecimal(v))){valid=false;break;}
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
  const attemptStartedAtMs=clock();
  let partialQuoteEvidence;
  try{
   const q=await read(evidence=>{partialQuoteEvidence=structuredClone(evidence);});
   const attemptFinishedAtMs=clock();
   const usable=q.status==='ok'&&Number.isInteger(q.quoteAt)&&Number.isInteger(q.bookAt)
    &&q.bookAt>=q.quoteAt&&q.bookAt-q.quoteAt<=30&&clock()+5000<deadlineMs;
   const count=usable?['yes','no'].filter(s=>q.sideAgrees?.[s]===true).length:-1;
   attempts.push({attemptStartedAtMs,attemptFinishedAtMs,status:usable?'ok':q.status==='ok'?'stale_or_late':q.status,quoteAt:q.quoteAt,bookAt:q.bookAt,sideAgrees:q.sideAgrees,askGapCents:q.askGapCents,snapshot:structuredClone(q)});
   if(q.status==='not_active'){best=q;break;}
   if(!best||count>bestCount){best=usable||q.status!=='ok'?q:null;bestCount=count;}
   if(count===2)break;
  }catch(e){
   attempts.push({attemptStartedAtMs,attemptFinishedAtMs:clock(),status:'error',error:String(e),...(partialQuoteEvidence?{partialQuoteEvidence}:{})});
   // The public getter manages per-host rate-limit backoff.
   if(e.rateLimited||/HTTP 429/.test(String(e)))break;
  }
 }
 return {...(best??{status:attempts.length?'error':'deadline'}),quoteSampling:{attempts}};
}

// Offline retry tests; no network calls or orders.

async function testRetryTimestamps(){
 let n=0;const ok=(v)=>{if(!v)throw Error('retry timestamp assertion '+(n+1));n++;};
 // Raw evidence must not turn malformed strings into executable depth.
 for(const malformed of ['0x31','4.9e1','+49',' 49','49 ','0b110001','-0','0x64','1e2','+100',' 100','100 ']){
  for(const row of [[malformed,100],[49,malformed]]){
   const result=readDepth({yes:51,no:51},{orderbook:{no:[row],yes:[[49,100]]}});
   ok(result.sideAgrees.yes===false&&result.depth.yes===0&&result.askGapCents.yes===null);
   ok(result.sideAgrees.no===true&&result.depth.no===100);
   ok(JSON.stringify(result.depthEvidence.bids.no.levels)===JSON.stringify([row]));
  }
 }
 const validDepth=readDepth({yes:51,no:51},{orderbook_fp:{no_dollars:[['0.4900','100.25']]},orderbook:{yes:[[49,100]]}});
 ok(validDepth.sideAgrees.yes&&validDepth.depth.yes===100.25&&validDepth.sideAgrees.no&&validDepth.depth.no===100);
 let t=100000,i=0;const clock=()=>t,wait=async ms=>{t+=ms;};
 const quote=(sides,tag)=>({status:'ok',quoteAt:100,bookAt:100,sideAgrees:sides,tag,depthEvidence:{tag}});
 const q1=quote({yes:true,no:false},'first'),q2=quote({yes:true,no:true},'second');
 const result=await samplePaperQuote({clock,wait,deadlineMs:120000,read:async()=>{t+=20;i++;if(i===1)throw Error('temporary');if(i===2)return q1;return q2;}});
 const a=result.quoteSampling.attempts;
 ok(a.length===3);ok(a[0].status==='error');ok(a[0].attemptStartedAtMs===100000);ok(a[0].attemptFinishedAtMs===100020);
 ok(a[1].attemptStartedAtMs===101270);ok(a[1].attemptFinishedAtMs===101290);ok(a[2].attemptStartedAtMs===104040);ok(a[2].attemptFinishedAtMs===104060);
 ok(result.tag==='second'&&result.depthEvidence.tag==='second');ok(a[1].snapshot.tag==='first'&&a[2].snapshot.tag==='second');q1.depthEvidence.tag='changed';ok(a[1].snapshot.depthEvidence.tag==='first');
 t=200000;i=0;const limited=await samplePaperQuote({clock,wait,deadlineMs:220000,read:async()=>{i++;t+=5;throw Error('HTTP 429');}});
 ok(i===1&&limited.quoteSampling.attempts.length===1);ok(limited.quoteSampling.attempts[0].attemptFinishedAtMs===200005);
 t=300000;i=0;const expired=await samplePaperQuote({clock,wait,deadlineMs:304000,read:async()=>{i++;return q2;}});
 ok(i===0&&expired.status==='deadline'&&expired.quoteSampling.attempts.length===0);
 t=400000;const stale=await samplePaperQuote({clock,wait,deadlineMs:410000,read:async()=>{t+=6000;return q2;}});
 ok(stale.quoteSampling.attempts[0].status==='stale_or_late');ok(stale.quoteSampling.attempts[0].attemptFinishedAtMs===406000);
 // A failed book request retains only the quote from that attempt; it cannot
 // be selected for a fill or be combined with the book from a later attempt.
 t=500000;i=0;
 const partial={ticker:'T',quoteRequestAt:500,quoteAt:500,bookRequestAt:500,rawMarketAsks:{yes:'0.51',no:'0.50'}};
 const recovered=await samplePaperQuote({clock,wait,deadlineMs:520000,read:async record=>{
  i++;t+=5;
  if(i===1){record(partial);partial.rawMarketAsks.yes='0.99';throw Error('HTTP 503');}
  return {...q2,tag:'fresh'};
 }});
 const failed=recovered.quoteSampling.attempts[0];
 ok(failed.status==='error'&&!failed.snapshot&&failed.partialQuoteEvidence.rawMarketAsks.yes==='0.51');
 ok(recovered.tag==='fresh'&&recovered.quoteSampling.attempts.length===2);
 ok(!recovered.partialQuoteEvidence&&!recovered.quoteSampling.attempts[1].partialQuoteEvidence);
 t=600000;i=0;
 const limitedPartial=await samplePaperQuote({clock,wait,deadlineMs:620000,read:async record=>{i++;record({...partial,quoteAt:600});throw Error('HTTP 429');}});
 ok(i===1&&limitedPartial.status==='error'&&!limitedPartial.asks);
 ok(limitedPartial.quoteSampling.attempts[0].partialQuoteEvidence.quoteAt===600);
 t=700000;i=0;
 const allPartial=await samplePaperQuote({clock,wait,deadlineMs:720000,read:async record=>{i++;record({ticker:'T',quoteAt:700+i});throw Error('HTTP 503');}});
 ok(i===3&&allPartial.status==='error'&&!allPartial.depth);
 ok(allPartial.quoteSampling.attempts.every((a,j)=>a.partialQuoteEvidence.quoteAt===701+j&&!a.snapshot));
 // Wrong market identity is retryable, never eligible for a fill.
 t=800000;i=0;
 const wrong={status:'market_identity_mismatch',ticker:'T',returnedTicker:'OTHER',marketStatus:'settled',rawMarketAsks:{yes:'0.99',no:'0.01'}};
 const identityRecovered=await samplePaperQuote({clock,wait,deadlineMs:820000,read:async()=>{i++;t+=5;return i===1?wrong:{...q2,tag:'identity-recovered'};}});
 ok(i===2&&identityRecovered.status==='ok'&&identityRecovered.tag==='identity-recovered');
 ok(identityRecovered.quoteSampling.attempts[0].snapshot.returnedTicker==='OTHER');
 ok(identityRecovered.quoteSampling.attempts[0].snapshot.marketStatus==='settled');
 ok(identityRecovered.quoteSampling.attempts[0].status==='market_identity_mismatch');
 t=900000;i=0;
 const identityFailed=await samplePaperQuote({clock,wait,deadlineMs:920000,read:async()=>{i++;return wrong;}});
 ok(i===3&&identityFailed.status==='market_identity_mismatch'&&!identityFailed.depth&&!identityFailed.asks);
 ok(identityFailed.quoteSampling.attempts.every(a=>a.snapshot.ticker==='T'&&a.snapshot.returnedTicker==='OTHER'));
 return n;
}

export {testRetryTimestamps};
