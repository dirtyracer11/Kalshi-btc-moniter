// Read-only audit of stored API price-field provenance. Legacy missing fields are counted, not inferred.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
// First verified production window with original price-field provenance (2026-12-09 05:05 UTC).
// Use both immutable window times, not attempt timestamps: losing signal or quote fields must not hide a regression.
const provenanceRequiredFromClose=1796793300;
const provenanceRequiredFromSignal=1796792700;
export function auditQuoteSources(windows){
 const result={completeWithFields:0,completeLegacy:0,partialWithFields:0,partialLegacy:0,errors:[]};
 const err=(where,why)=>result.errors.push({where,why});
 for(const [ticker,w] of Object.entries(windows)){
  for(const [i,a] of (w.execution?.quoteSampling?.attempts??[]).entries()){
   const complete=a.snapshot?.status==='ok';
   const partial=!complete&&a.partialQuoteEvidence!=null;
   if(!complete&&!partial)continue;
   const q=complete?a.snapshot:a.partialQuoteEvidence,where=`${ticker}:${i}`;
   if(!Object.hasOwn(q,'rawMarketAskFields')){
    if(!Number.isSafeInteger(w.signal)&&!Number.isSafeInteger(w.close)){err(where,'cannot establish legacy provenance: both window timestamps missing or invalid');continue;}
    if((Number.isSafeInteger(w.signal)&&w.signal>=provenanceRequiredFromSignal)||(Number.isSafeInteger(w.close)&&w.close>=provenanceRequiredFromClose)){err(where,'missing required price-field provenance after verified rollout');continue;}
    result[complete?'completeLegacy':'partialLegacy']++;continue;
   }
   result[complete?'completeWithFields':'partialWithFields']++;
   for(const side of ['yes','no']){
    const field=q.rawMarketAskFields?.[side],raw=q.rawMarketAsks?.[side];
    if(field!==`${side}_ask`&&field!==`${side}_ask_dollars`){err(where,`${side}: unknown field`);continue;}
    // Distinguish a captured null/malformed value from evidence that was never retained.
    if(partial&&(!q.rawMarketAsks||!Object.hasOwn(q.rawMarketAsks,side))){err(where,`${side}: raw partial price evidence missing`);continue;}
    // An incomplete quote may retain malformed input without normalized prices.
    if(partial&&!q.rawAsks&&!q.asks)continue;
    const valid=typeof raw==='number'?Number.isFinite(raw)&&raw>=0:typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)&&Number.isFinite(Number(raw));
    const p=Number(raw)/(field.endsWith('_dollars')?1:100);
    if(!valid||p<0||p>1){err(where,`${side}: invalid raw price`);continue;}
    if(q.rawAsks?.[side]!==p||q.asks?.[side]!==Math.ceil(100*p-1e-9))err(where,`${side}: normalization mismatch`);
   }
  }
 }
 return result;
}

export function testQuoteSources(){
 let n=0;const ok=v=>{if(!v)throw Error(`quote provenance test ${n+1}`);n++};
 const q={status:'ok',rawMarketAskFields:{yes:'yes_ask_dollars',no:'no_ask'},rawMarketAsks:{yes:'0.5125',no:48},rawAsks:{yes:.5125,no:.48},asks:{yes:52,no:48}};
 const run=a=>auditQuoteSources({T:{signal:provenanceRequiredFromSignal-900,execution:{quoteSampling:{attempts:[a]}}}});
 ok(run({snapshot:q}).errors.length===0);
 ok(run({snapshot:q}).completeWithFields===1);
 const legacy={...q};delete legacy.rawMarketAskFields;
 ok(run({snapshot:legacy}).completeLegacy===1);
 ok(run({snapshot:{...q,rawMarketAskFields:{...q.rawMarketAskFields,yes:'yes_ask'}}}).errors.length===1);
 ok(run({snapshot:{...q,rawMarketAskFields:{...q.rawMarketAskFields,no:'yes_ask'}}}).errors.length===1);
 ok(run({snapshot:{...q,rawMarketAsks:{...q.rawMarketAsks,yes:'0x1'}}}).errors.length===1);
 ok(run({snapshot:{...q,asks:{...q.asks,yes:51}}}).errors.length===1);
 ok(run({snapshot:{...q,rawAsks:{...q.rawAsks,no:.49}}}).errors.length===1);
 ok(run({snapshot:{...q,rawMarketAsks:{...q.rawMarketAsks,no:true}}}).errors.length===1);
 const partial={rawMarketAskFields:q.rawMarketAskFields,rawMarketAsks:{yes:null,no:'malformed'}};
 ok(run({partialQuoteEvidence:partial}).partialWithFields===1);
 ok(run({partialQuoteEvidence:partial}).errors.length===0);
 ok(run({partialQuoteEvidence:{...q,status:undefined}}).errors.length===0);
 ok(run({partialQuoteEvidence:{...q,asks:{...q.asks,no:49}}}).errors.length===1);
 ok(run({snapshot:{status:'market_identity_mismatch'}}).errors.length===0);
 ok(run({snapshot:{...q,rawMarketAskFields:null}}).errors.length===2);
 const at=(snapshot,signal)=>auditQuoteSources({T:{signal,execution:{quoteSampling:{attempts:[{snapshot}]}}}});
 ok(at(legacy,provenanceRequiredFromSignal-1).completeLegacy===1);
 ok(at(legacy,provenanceRequiredFromSignal).errors.length===1);
 ok(at(legacy,provenanceRequiredFromSignal+900).completeLegacy===0);
 ok(at(q,provenanceRequiredFromSignal).errors.length===0);
 const byClose=(snapshot,close,signal)=>auditQuoteSources({T:{close,signal,execution:{quoteSampling:{attempts:[{snapshot}]}}}});
 ok(byClose(legacy,provenanceRequiredFromClose-900,undefined).completeLegacy===1);
 ok(byClose(legacy,provenanceRequiredFromClose,undefined).errors.length===1);
 ok(byClose(legacy,provenanceRequiredFromClose,provenanceRequiredFromSignal-900).errors.length===1);
 ok(byClose(legacy,provenanceRequiredFromClose,'invalid').errors.length===1);
 ok(byClose(q,provenanceRequiredFromClose,undefined).errors.length===0);
 const partialAt=(e,close,signal)=>auditQuoteSources({T:{close,signal,execution:{quoteSampling:{attempts:[{status:'error',partialQuoteEvidence:e}]}}}});
 const missingPartial={rawMarketAsks:{yes:'0.41',no:'0.60'}};
 ok(partialAt(missingPartial,provenanceRequiredFromClose-900,undefined).partialLegacy===1);
 ok(partialAt(missingPartial,provenanceRequiredFromClose,undefined).errors.length===1);
 ok(partialAt(missingPartial,undefined,provenanceRequiredFromSignal).errors.length===1);
 ok(partialAt(partial,provenanceRequiredFromClose,undefined).errors.length===0);
 ok(partialAt({...q,status:undefined},provenanceRequiredFromClose,undefined).partialWithFields===1);
 ok(byClose(legacy,undefined,undefined).errors.length===1);
 ok(byClose(legacy,'invalid',null).completeLegacy===0);
 ok(partialAt(missingPartial,undefined,undefined).errors.length===1);
 ok(byClose(q,undefined,undefined).errors.length===0);
 ok(partialAt({rawMarketAskFields:q.rawMarketAskFields},provenanceRequiredFromClose,undefined).errors.length===2);
 ok(partialAt({...partial,rawMarketAsks:{yes:null}},provenanceRequiredFromClose,undefined).errors.length===1);
 ok(partialAt({...partial,rawMarketAsks:{yes:null,no:null}},provenanceRequiredFromClose,undefined).errors.length===0);
 return n;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const ledger=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));
 const result=auditQuoteSources(ledger.bankrollResearch500Sized.windows);
 console.log(JSON.stringify({tests:testQuoteSources(),...result},null,2));
 if(result.errors.length)process.exitCode=1;
}
