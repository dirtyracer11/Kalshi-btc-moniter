// Public order books list bids. Opposite bids imply the executable asks.
export function readDepth(asks,book) {
 const depthEvidence={requestedDepth:10,bids:{}},depth={},sideAgrees={};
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
  // One-contract controls require visible depth at the actual simulated ask.
  sideAgrees[side]=valid&&Number.isInteger(asks[side])&&Math.abs(best-asks[side])<=1;
  depth[side]=sideAgrees[side]?levelsAtAsk.reduce((n,x)=>n+(x.price<=asks[side]?x.size:0),0):0;
 }
 const formats=new Set(Object.values(depthEvidence.bids).filter(x=>x.source!=='absent').map(x=>x.bidMultiplier));
 if(formats.size===1)depthEvidence.bidMultiplier=[...formats][0]; // Legacy audit tools.
 return {depthEvidence,depth,sideAgrees};
}
