// Read-only depth audit for mixed legacy and guarded evidence schemas.
// No network, fills, or changes to the ledger.
function auditDepth(q, side) {
 const ev=q.depthEvidence, b=ev?.bids?.[side==="yes"?"no":"yes"]; if(!Array.isArray(b?.levels))return {missing:true};
 const m=b.bidMultiplier??ev.bidMultiplier, ask=q.asks?.[side];
 if(![1,100].includes(m)||!Number.isInteger(ask))return {error:"bad multiplier or ask"};
 if(q.sideAgrees===undefined){const sum=b.levels.reduce((s,[p,n])=>s+(Number(p)*m+1e-8>=100-(ask+1)?Number(n):0),0);return {schema:"legacy",expected:sum};}
 const prices=[],seen=new Set();let valid=true;
 for(const row of b.levels){if(!Array.isArray(row)||row.length!==2||row.some(v=>!["string","number"].includes(typeof v)||String(v).trim()==="")){valid=false;break;}const price=Number(row[0])*m,qty=Number(row[1]),key=price.toFixed(8);if(!Number.isFinite(price)||price<0||price>100||!Number.isFinite(qty)||qty<0||seen.has(key)){valid=false;break;}seen.add(key);if(qty>0)prices.push({ask:Math.ceil(100-price-1e-8),qty});}
 const best=Math.min(...prices.map(x=>x.ask)),agrees=valid&&Math.abs(best-ask)<=1;
 return {schema:"guarded",agrees,expected:agrees?prices.reduce((s,x)=>s+(x.ask<=ask?x.qty:0),0):0};
}
export {auditDepth};
