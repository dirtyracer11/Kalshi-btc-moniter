// Read-only audit of the durable REST retry trail. No trading or network calls.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
function modernRetryTrailIssues(w){
 // First recorded timestamped retry window: KXBTC15M-26DEC051430-30.
 if(!Number.isFinite(w.close)||w.close<1796499000)return [];
 const q=w.execution,a=q?.quoteSampling?.attempts;
 // The fail-closed gate may deliberately skip collection or veto an already sampled quote.
 if(q?.status==='paper_paused'){
  if(!['local_paper_pause','remote_paper_pause','paper_control_unverified','execution_deadline'].includes(q.reason))return ['invalid paper pause reason'];
  if(Object.values(w.entries??{}).some(e=>['pending','settled'].includes(e?.state)))return ['filled position despite paper pause'];
  if(a==null)return [];
  if(Array.isArray(a)&&!a.length)return [];
 }
 if(!Array.isArray(a))return ['missing modern retry trail'];
 if(!a.length&&q.status!=='deadline')return ['empty modern retry trail without deadline'];
 if(a.length&&q.status==='deadline')return ['deadline status with recorded attempts'];
 return a.flatMap((v,i)=>!Number.isSafeInteger(v?.attemptStartedAtMs)||!Number.isSafeInteger(v?.attemptFinishedAtMs)?['missing modern retry timestamps: '+i]:[]);
}
export function auditRetryEvidence(windows) {
 const report={windows:0,attempts:0,rawSnapshots:0,timestamped:0,legacyMissingSnapshots:0,legacyUntimed:0,selectedMatched:0,issues:[]};
 const canon=v=>Array.isArray(v)?v.map(canon):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])])):v;
 const same=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
 for(const [ticker,w] of Object.entries(windows)){
  report.windows++;
  if(!w||typeof w!=='object'||Array.isArray(w)||!Number.isSafeInteger(w.close)||w.close<=0){
   report.issues.push({ticker,message:'invalid window or close timestamp'});continue;
  }
  for(const message of modernRetryTrailIssues(w))report.issues.push({ticker,message});
  const q=w.execution, rawAttempts=q?.quoteSampling?.attempts;
  if(rawAttempts!=null&&!Array.isArray(rawAttempts))report.issues.push({ticker,message:'invalid retry trail type'});
  const attempts=Array.isArray(rawAttempts)?rawAttempts:[];
  if(w.close>=1796499000&&!['ok','not_active','market_identity_mismatch','error','deadline','paper_paused'].includes(q?.status))report.issues.push({ticker,message:'invalid modern selected execution status'});
  if(w.close>=1796499000&&attempts.length>3)report.issues.push({ticker,message:'retry count exceeds three-attempt policy'});
  let previousEnd=-Infinity;
  for(const [i,a] of attempts.entries()){
   report.attempts++;
   const issue=msg=>report.issues.push({ticker,attempt:i,message:msg});
   if(!a||typeof a!=='object'||Array.isArray(a)){issue('invalid retry attempt record');continue;}
   if(w.close>=1796499000){
    if(!['ok','stale_or_late','error','not_active','market_identity_mismatch'].includes(a.status))issue('invalid modern retry status');
    if(a.snapshot!=null&&(typeof a.snapshot!=='object'||Array.isArray(a.snapshot)||!['ok','not_active','market_identity_mismatch'].includes(a.snapshot.status)))issue('invalid modern snapshot status or shape');
    if(a.status==='error'&&a.snapshot!=null)issue('failed retry must retain error evidence rather than a snapshot');
   }
   if(w.close>=1796499000&&i<attempts.length-1){
    if(a.status==='not_active'||(a.status==='ok'&&a.sideAgrees?.yes===true&&a.sideAgrees?.no===true)||(a.status==='error'&&/HTTP 429/.test(String(a.error))))issue('retry continued after terminal attempt');
   }
   const start=a.attemptStartedAtMs,end=a.attemptFinishedAtMs;
   if(start==null&&end==null)report.legacyUntimed++;
   else {
    report.timestamped++;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start<previousEnd||end>=w.close*1000)issue('invalid retry chronology');
    if(w.close>=1796499000&&Number.isSafeInteger(w.signal)&&Number.isSafeInteger(start)&&start<w.signal*1000)issue('retry began before signal time');
    if(w.close>=1796499000&&Number.isSafeInteger(w.predictionObservedAt)&&Number.isSafeInteger(start)&&start<w.predictionObservedAt*1000)issue('retry began before prediction observation');
    if(Number.isSafeInteger(end))previousEnd=end;
   }
   if(a.snapshot){
    report.rawSnapshots++;
    if(a.snapshot.ticker!==ticker)issue('snapshot ticker mismatch');
    if(a.status!==a.snapshot.status&&!(a.status==='stale_or_late'&&a.snapshot.status==='ok'))issue('retry metadata differs from snapshot: status');
    for(const key of ['quoteAt','bookAt','sideAgrees','askGapCents'])if(!same(a[key],a.snapshot[key]))issue('retry metadata differs from snapshot: '+key);
    }else if(a.status==='error'){
    if((start!=null||end!=null)&&(typeof a.error!=='string'||!a.error.trim()))issue('timestamped failed retry missing error evidence');
   }else {
    if(start!=null||end!=null)issue('timestamped retry missing raw snapshot');
    else report.legacyMissingSnapshots++;
   }
   if(a.snapshot?.status==='ok'&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)){
    if(w.close>=1796499000){
     for(const side of ['yes','no']){
      const b=a.snapshot.depthEvidence?.bids?.[side];
      if(!b||!Array.isArray(b.levels)||!['orderbook','orderbook_fp'].includes(b.source)||b.bidMultiplier!==(b.source==='orderbook_fp'?100:1)){
       issue('missing or invalid raw depth evidence: '+side);continue;
      }
      const seen=new Set();
      for(const level of b.levels){
       const numeric=v=>typeof v==='number'?Number.isFinite(v)&&v>=0:typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(Number(v));
       if(!Array.isArray(level)||level.length!==2||!numeric(level[0])||!numeric(level[1])||Number(level[0])*b.bidMultiplier<0||Number(level[0])*b.bidMultiplier>100||Number(level[1])<0){
        issue('invalid raw depth level: '+side);break;
       }
       const key=(Number(level[0])*b.bidMultiplier).toFixed(8);
       if(seen.has(key)){issue('duplicate raw depth price: '+side);break;}
       seen.add(key);
      }
     }
    }
    const {quoteAt,bookAt}=a.snapshot;
    if(w.close>=1796499000&&Number.isSafeInteger(quoteAt)&&Number.isSafeInteger(a.snapshot.bookRequestAt)&&a.snapshot.bookRequestAt<quoteAt)issue('book request precedes quote response');
    if(a.status==='ok'&&Number.isSafeInteger(quoteAt)&&Number.isSafeInteger(bookAt)&&(bookAt<quoteAt||bookAt-quoteAt>30))issue('successful retry violates quote/book freshness');
    if(a.status==='ok'&&Number.isSafeInteger(w.signal)&&end+5000>=(w.signal+240)*1000)issue('successful retry violates entry deadline margin');
   }
   // An otherwise usable snapshot cannot be relabeled stale to conceal a discarded quote.
   if(w.close>=1796499000&&a.status==='stale_or_late'&&a.snapshot?.status==='ok'){
    const {quoteAt,bookAt}=a.snapshot;
    if(Number.isSafeInteger(quoteAt)&&Number.isSafeInteger(bookAt)&&bookAt>=quoteAt&&bookAt-quoteAt<=30&&
       Number.isSafeInteger(w.signal)&&Number.isSafeInteger(end)&&end+5000<(w.signal+240)*1000)
     issue('usable snapshot mislabeled stale or late');
   }
   // A failed book request can retain a partial quote, but it is never a complete snapshot.
   if(w.close>=1796499000&&a.partialQuoteEvidence!=null){
    const p=a.partialQuoteEvidence;
    if(a.status!=='error'||a.snapshot!=null)issue('partial quote attached to nonfailed retry or complete snapshot');
    if(typeof p!=='object'||Array.isArray(p))issue('invalid partial quote shape');
    else {
     if(p.ticker!==ticker)issue('partial quote ticker mismatch');
     if(!['active','open'].includes(p.marketStatus))issue('invalid partial quote market status');
     if(Number.isSafeInteger(start)&&Number.isSafeInteger(end)){
      const inInterval=t=>Number.isSafeInteger(t)&&t>=Math.floor(start/1000)&&t<=Math.floor(end/1000);
      if(!inInterval(p.quoteRequestAt)||!inInterval(p.quoteAt)||p.quoteRequestAt>p.quoteAt)issue('invalid partial quote chronology');
      if(p.bookRequestAt!=null&&(!inInterval(p.bookRequestAt)||p.bookRequestAt<p.quoteAt))issue('invalid partial book request chronology');
     }
     if(p.bookAt!=null||p.depthEvidence!=null)issue('partial quote contains completed book evidence');
    }
   }
   if(a.snapshot&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)){
    for(const [requestKey,responseKey] of [['quoteRequestAt','quoteAt'],['bookRequestAt','bookAt']]){
     const request=a.snapshot[requestKey],response=a.snapshot[responseKey];
     if((a.snapshot.status==='ok'||request!=null)&&(!Number.isSafeInteger(request)||request<Math.floor(start/1000)||request>Math.floor(end/1000)||(Number.isSafeInteger(response)&&request>response)))issue('invalid request chronology: '+requestKey);
    }
    for(const key of ['quoteAt','bookAt']){
     const at=a.snapshot[key];
     if((a.snapshot.status==='ok'||at!=null)&&(!Number.isSafeInteger(at)||at<Math.floor(start/1000)||at>Math.floor(end/1000)))issue('snapshot timestamp outside retry interval: '+key);
    }
   }
  }
  // A terminal non-active market vetoes earlier usable snapshots; it must
  // not be reported as a lost quote or permit a simulated position.
  const terminal=attempts[attempts.length-1];
  const inactive=terminal?.status==='not_active'&&terminal.snapshot?.status==='not_active';
  if(w.close>=1796499000){
   if(inactive){
    if(q?.status!=='paper_paused'){
     const {quoteSampling,...selected}=q??{};
     if(!same(terminal.snapshot,selected))report.issues.push({ticker,message:'terminal inactive snapshot not selected'});
    }
    if(Object.values(w.entries??{}).some(e=>['pending','settled'].includes(e?.state)))report.issues.push({ticker,message:'filled position despite terminal inactive market'});
   }else if(q?.status==='not_active')report.issues.push({ticker,message:'selected inactive status lacks terminal snapshot'});
   if(!inactive&&q?.status!=='ok'&&q?.status!=='paper_paused'&&attempts.some(a=>a?.status==='ok'&&a.snapshot?.status==='ok'))report.issues.push({ticker,message:'usable retry discarded without selected snapshot'});
  }
  if(q?.status==='ok'&&(w.close>=1796499000||attempts.some(a=>a?.snapshot))){
   const {quoteSampling,...selected}=q;
   if(attempts.some(a=>a?.status==='ok'&&a.snapshot&&same(a.snapshot,selected)))report.selectedMatched++;
   else report.issues.push({ticker,message:'selected quote is not a complete recorded retry snapshot'});
   // The collector selects the first usable snapshot with maximum side agreement.
   // Verify this separately from snapshot membership; prices and outcomes play no role.
   if(w.close>=1796499000){
    const score=a=>['yes','no'].filter(side=>a.snapshot.sideAgrees?.[side]===true).length;
    const best=attempts.filter(a=>a?.status==='ok'&&a.snapshot?.status==='ok').reduce((b,a)=>!b||score(a)>score(b)?a:b,null);
    if(best&&!same(best.snapshot,selected))report.issues.push({ticker,message:'selected retry violates first-best side agreement policy'});
   }
  }
 }
 return report;
}
export function testRetryEvidenceAudit(){
 let n=0;const ok=v=>{if(!v)throw Error('retry evidence assertion '+(n+1));n++;};
 const snapshot={ticker:'T',status:'ok',quoteRequestAt:100,quoteAt:100,bookRequestAt:100,bookAt:100,sideAgrees:{yes:true,no:true},askGapCents:{yes:0,no:0},depthEvidence:{levels:[['0.5','10']]}};
 const attempt={...snapshot,snapshot,attemptStartedAtMs:100000,attemptFinishedAtMs:100100};
 const make=(a=attempt,q=snapshot)=>({T:{close:200,execution:{...q,quoteSampling:{attempts:[a]}}}});
 let r=auditRetryEvidence(make());ok(r.issues.length===0&&r.selectedMatched===1&&r.timestamped===1);
 r=auditRetryEvidence(make({...attempt,attemptFinishedAtMs:99999}));ok(r.issues.some(x=>x.message==='invalid retry chronology'));
 r=auditRetryEvidence(make({...attempt,attemptFinishedAtMs:200001}));ok(r.issues.length===1);
 r=auditRetryEvidence(make({...attempt,quoteAt:99}));ok(r.issues.some(x=>x.message.includes('metadata')));
 r=auditRetryEvidence(make(attempt,{...snapshot,depthEvidence:{levels:[]}}));ok(r.issues.some(x=>x.message.includes('complete recorded')));
 r=auditRetryEvidence(make({...attempt,attemptStartedAtMs:undefined,attemptFinishedAtMs:undefined,snapshot:undefined}));ok(r.issues.length===0&&r.legacyUntimed===1&&r.legacyMissingSnapshots===1);
 const w=make();w.T.execution.quoteSampling.attempts.push({...attempt,attemptStartedAtMs:100050,attemptFinishedAtMs:100200});ok(auditRetryEvidence(w).issues.some(x=>x.message==='invalid retry chronology'));
 r=auditRetryEvidence(make({...attempt,snapshot:{...snapshot,ticker:'X'}}));ok(r.issues.some(x=>x.message==='snapshot ticker mismatch'));
 r=auditRetryEvidence(make({...attempt,snapshot:undefined}));ok(r.issues.some(x=>x.message==='timestamped retry missing raw snapshot')&&r.legacyMissingSnapshots===0);
 const shifted={...snapshot,quoteAt:99,bookAt:101};
 r=auditRetryEvidence(make({...attempt,...shifted,snapshot:shifted},shifted));ok(r.issues.filter(x=>x.message.includes('outside retry interval')).length===2);
 const boundary={...snapshot,bookAt:101};
 r=auditRetryEvidence(make({...attempt,...boundary,snapshot:boundary,attemptFinishedAtMs:101000},boundary));ok(r.issues.length===0);
 r=auditRetryEvidence(make({...attempt,attemptFinishedAtMs:200000}));ok(r.issues.some(x=>x.message==='invalid retry chronology'));
 r=auditRetryEvidence(make({...attempt,status:'error'}));ok(r.issues.some(x=>x.message==='retry metadata differs from snapshot: status'));
 const missingRequest={...snapshot,quoteRequestAt:undefined};
 r=auditRetryEvidence(make({...attempt,snapshot:missingRequest},missingRequest));ok(r.issues.some(x=>x.message==='invalid request chronology: quoteRequestAt'));
 const reversedRequest={...snapshot,bookRequestAt:101};
 r=auditRetryEvidence(make({...attempt,snapshot:reversedRequest,attemptFinishedAtMs:101000},reversedRequest));ok(r.issues.some(x=>x.message==='invalid request chronology: bookRequestAt'));
 const earlyRequest={...snapshot,quoteRequestAt:99};
 r=auditRetryEvidence(make({...attempt,snapshot:earlyRequest},earlyRequest));ok(r.issues.some(x=>x.message==='invalid request chronology: quoteRequestAt'));
 const stale={...attempt,status:'stale_or_late'};
 const rejected=make(stale,{status:'error'});ok(auditRetryEvidence(rejected).issues.length===0);
 r=auditRetryEvidence(make(stale));ok(r.issues.some(x=>x.message.includes('complete recorded')));
 const failed={attemptStartedAtMs:100000,attemptFinishedAtMs:100100,status:'error',error:'HTTP 429'};
 ok(auditRetryEvidence(make(failed,{status:'error'})).issues.length===0);
 r=auditRetryEvidence(make({...failed,error:undefined},{status:'error'}));ok(r.issues.some(x=>x.message==='timestamped failed retry missing error evidence'));

 for(const [w,expected] of [[{"close":1796498999},0],[{"close":1796499000},1],[{"close":1796499000,"execution":{"status":"ok","quoteSampling":{"attempts":[]}}},1],[{"close":1796499000,"execution":{"status":"deadline","quoteSampling":{"attempts":[]}}},0],[{"close":1796499000,"execution":{"status":"ok","quoteSampling":{"attempts":[{"attemptStartedAtMs":100,"attemptFinishedAtMs":200}]}}},0],[{"close":1796499000,"execution":{"status":"ok","quoteSampling":{"attempts":[{}]}}},1],[{"close":1796499000,"execution":{"status":"deadline","quoteSampling":{"attempts":[{"attemptStartedAtMs":100,"attemptFinishedAtMs":200}]}}},1],[{"close":1796499000,"execution":{"status":"error","quoteSampling":{"attempts":[{"attemptStartedAtMs":100,"attemptFinishedAtMs":null}]}}},1]])ok(modernRetryTrailIssues(w).length===expected);
 const modern=make(failed);modern.T.close=1796500000;ok(auditRetryEvidence(modern).issues.some(x=>x.message.includes('complete recorded')));
 const malformed=make();malformed.T.execution.quoteSampling.attempts={bad:true};ok(auditRetryEvidence(malformed).issues.some(x=>x.message==='invalid retry trail type'));
 const nullAttempt=make(null);ok(auditRetryEvidence(nullAttempt).issues.some(x=>x.message==='invalid retry attempt record'));
 const reversed={...snapshot,quoteRequestAt:101,quoteAt:101};
 r=auditRetryEvidence(make({...attempt,...reversed,snapshot:reversed,attemptFinishedAtMs:101100},reversed));ok(r.issues.some(x=>x.message==='successful retry violates quote/book freshness'));
 const aged={...snapshot,bookRequestAt:131,bookAt:131};
 r=auditRetryEvidence(make({...attempt,...aged,snapshot:aged,attemptFinishedAtMs:131100},aged));ok(r.issues.some(x=>x.message==='successful retry violates quote/book freshness'));
 const near=make();near.T.signal=-135;ok(auditRetryEvidence(near).issues.some(x=>x.message==='successful retry violates entry deadline margin'));
 ok(auditRetryEvidence({T:null}).issues.some(x=>x.message==='invalid window or close timestamp'));
 ok(auditRetryEvidence({T:{}}).issues.some(x=>x.message==='invalid window or close timestamp'));
 const modernDepth={yes:{source:'orderbook_fp',bidMultiplier:100,levels:[['0.50','10.25']]},no:{source:'orderbook_fp',bidMultiplier:100,levels:[]}};
 const depthCase=bids=>{const s={...snapshot,depthEvidence:{bids}};const x=make({...attempt,snapshot:s},s);x.T.close=1796500000;return auditRetryEvidence(x);};
 ok(depthCase(modernDepth).issues.length===0);
 ok(depthCase({yes:modernDepth.yes}).issues.some(x=>x.message==='missing or invalid raw depth evidence: no'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['0.50','']]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['1.01','10']]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['0.50','-1']]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,bidMultiplier:0}}).issues.some(x=>x.message==='missing or invalid raw depth evidence: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['0.50','10'],['0.5000','20']]}}).issues.some(x=>x.message==='duplicate raw depth price: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['0.50','10','extra']]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,source:'absent',levels:[],bidMultiplier:1}}).issues.some(x=>x.message==='missing or invalid raw depth evidence: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,source:'orderbook',bidMultiplier:100}}).issues.some(x=>x.message==='missing or invalid raw depth evidence: yes'));
 ok(depthCase({...modernDepth,yes:{source:'orderbook',bidMultiplier:1,levels:[['50','10']]}}).issues.length===0);

 // Reject coercible non-decimal raw fields consistently with the derived-depth auditor.
 for(const invalid of ['0x10','1e2','+10',' 10','10 ']){
  ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['0.50',invalid]]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 }
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[['5e-1','10']]}}).issues.some(x=>x.message==='invalid raw depth level: yes'));
 ok(depthCase({...modernDepth,yes:{...modernDepth.yes,levels:[[0.5,10.25]]}}).issues.length===0);
 const selectionCase=(first,second,chooseSecond)=>{
  const s1={...snapshot,sideAgrees:first,depthEvidence:{bids:modernDepth},tag:'first'};
  const s2={...snapshot,sideAgrees:second,depthEvidence:{bids:modernDepth},tag:'second'};
  const x=make({...attempt,...s1,snapshot:s1},chooseSecond?s2:s1);x.T.close=1796500000;
  x.T.execution.quoteSampling.attempts.push({...attempt,...s2,snapshot:s2,attemptStartedAtMs:100200,attemptFinishedAtMs:100300});
  return auditRetryEvidence(x);
 };
 const one={yes:true,no:false},two={yes:true,no:true};
 ok(selectionCase(one,two,true).issues.length===0);
 ok(selectionCase(one,two,false).issues.some(x=>x.message==='selected retry violates first-best side agreement policy'));
 ok(selectionCase(one,one,false).issues.length===0);
 ok(selectionCase(one,one,true).issues.some(x=>x.message==='selected retry violates first-best side agreement policy'));
 // Terminal retries must not be followed by another attempt.
 const terminal=(a)=>{const x=make(a,{status:'error'});x.T.close=1796500000;
  x.T.execution.quoteSampling.attempts.push({...failed,attemptStartedAtMs:100200,attemptFinishedAtMs:100300});return x;};
 ok(auditRetryEvidence(terminal({...attempt,status:'not_active'})).issues.some(x=>x.message==='retry continued after terminal attempt'));
 ok(auditRetryEvidence(terminal(attempt)).issues.some(x=>x.message==='retry continued after terminal attempt'));
 ok(auditRetryEvidence(terminal(failed)).issues.some(x=>x.message==='retry continued after terminal attempt'));
 ok(!auditRetryEvidence(terminal({...failed,error:'HTTP 503'})).issues.some(x=>x.message==='retry continued after terminal attempt'));
 const excessive=terminal({...failed,error:'HTTP 503'});
 excessive.T.execution.quoteSampling.attempts.push({...failed,attemptStartedAtMs:100400,attemptFinishedAtMs:100500},{...failed,attemptStartedAtMs:100600,attemptFinishedAtMs:100700});
 ok(auditRetryEvidence(excessive).issues.some(x=>x.message==='retry count exceeds three-attempt policy'));
 const reversedBook={...snapshot,quoteRequestAt:100,quoteAt:101,bookRequestAt:100,bookAt:101,depthEvidence:{bids:modernDepth}};
 const reversedBookCase=make({...attempt,...reversedBook,snapshot:reversedBook,attemptFinishedAtMs:101100},reversedBook);reversedBookCase.T.close=1796500000;
 ok(auditRetryEvidence(reversedBookCase).issues.some(x=>x.message==='book request precedes quote response'));
 const validSnapshot={...snapshot,depthEvidence:{bids:modernDepth}};
 const discarded=make({...attempt,snapshot:validSnapshot},{status:'error'});discarded.T.close=1796500000;
 ok(auditRetryEvidence(discarded).issues.some(x=>x.message==='usable retry discarded without selected snapshot'));
 const allFailed=make(failed,{status:'error'});allFailed.T.close=1796500000;
 ok(auditRetryEvidence(allFailed).issues.length===0);
 const paused=structuredClone(discarded);paused.T.execution.status='paper_paused';paused.T.execution.reason='remote_paper_pause';
 ok(auditRetryEvidence(paused).issues.length===0);
 const noCollection={T:{close:1796500000,execution:{status:'paper_paused',reason:'local_paper_pause'}}};
 ok(auditRetryEvidence(noCollection).issues.length===0);
 const badPause=structuredClone(paused);badPause.T.execution.reason='unknown';
 ok(auditRetryEvidence(badPause).issues.some(x=>x.message==='invalid paper pause reason'));
 const filledPause=structuredClone(paused);filledPause.T.entries={directional:{state:'settled'}};
 ok(auditRetryEvidence(filledPause).issues.some(x=>x.message==='filled position despite paper pause'));
 const malformedPause=structuredClone(paused);malformedPause.T.execution.quoteSampling.attempts={bad:true};
 ok(auditRetryEvidence(malformedPause).issues.some(x=>x.message==='invalid retry trail type'));
 const deadlinePause={T:{close:1796500000,execution:{status:'paper_paused',reason:'execution_deadline',quoteSampling:{attempts:[]}}}};
 ok(auditRetryEvidence(deadlinePause).issues.length===0);
 const earlyCase=make({...attempt,snapshot:validSnapshot},validSnapshot);earlyCase.T.close=1796500000;earlyCase.T.signal=101;
 ok(auditRetryEvidence(earlyCase).issues.some(x=>x.message==='retry began before signal time'));
 earlyCase.T.signal=100;ok(!auditRetryEvidence(earlyCase).issues.some(x=>x.message==='retry began before signal time'));
 earlyCase.T.predictionObservedAt=101;ok(auditRetryEvidence(earlyCase).issues.some(x=>x.message==='retry began before prediction observation'));
 earlyCase.T.predictionObservedAt=100;ok(!auditRetryEvidence(earlyCase).issues.some(x=>x.message==='retry began before prediction observation'));
 const unknownStatus={T:{close:1796500000,execution:{status:'unknown',quoteSampling:{attempts:[{status:'unknown',attemptStartedAtMs:100000,attemptFinishedAtMs:100100,snapshot:{ticker:'T',status:'unknown'}}]}}}};
 ok(auditRetryEvidence(unknownStatus).issues.some(x=>x.message==='invalid modern retry status'));
 ok(auditRetryEvidence(unknownStatus).issues.some(x=>x.message==='invalid modern snapshot status or shape'));
 const errorSnapshot=make({...failed,snapshot:{ticker:'T',status:'error'}},{status:'error'});errorSnapshot.T.close=1796500000;
 ok(auditRetryEvidence(errorSnapshot).issues.some(x=>x.message==='failed retry must retain error evidence rather than a snapshot'));
 const arraySnapshot=make({...failed,snapshot:[]},{status:'error'});arraySnapshot.T.close=1796500000;
 ok(auditRetryEvidence(arraySnapshot).issues.some(x=>x.message==='invalid modern snapshot status or shape'));
 const invalidSelected=make(failed,{status:'corrupt'});invalidSelected.T.close=1796500000;
 ok(auditRetryEvidence(invalidSelected).issues.some(x=>x.message==='invalid modern selected execution status'));
 const missingSelected=structuredClone(invalidSelected);delete missingSelected.T.execution.status;
 ok(auditRetryEvidence(missingSelected).issues.some(x=>x.message==='invalid modern selected execution status'));
 ok(!auditRetryEvidence(allFailed).issues.some(x=>x.message==='invalid modern selected execution status'));
 const partial={ticker:'T',marketStatus:'active',quoteRequestAt:100,quoteAt:100,rawMarketAsks:{yes:'0.51',no:'0.50'}};
 const partialCase=(p,a=failed)=>{const x=make({...a,partialQuoteEvidence:p},{status:'error'});x.T.close=1796500000;return auditRetryEvidence(x);};
 ok(partialCase(partial).issues.length===0);
 ok(partialCase({...partial,bookRequestAt:100}).issues.length===0);
 ok(partialCase({...partial,ticker:'WRONG'}).issues.some(x=>x.message==='partial quote ticker mismatch'));
 ok(partialCase({...partial,marketStatus:'settled'}).issues.some(x=>x.message==='invalid partial quote market status'));
 ok(partialCase({...partial,quoteRequestAt:99}).issues.some(x=>x.message==='invalid partial quote chronology'));
 ok(partialCase({...partial,quoteAt:101}).issues.some(x=>x.message==='invalid partial quote chronology'));
 ok(partialCase({...partial,bookRequestAt:99}).issues.some(x=>x.message==='invalid partial book request chronology'));
 ok(partialCase({...partial,bookAt:100}).issues.some(x=>x.message==='partial quote contains completed book evidence'));
 ok(partialCase([]).issues.some(x=>x.message==='invalid partial quote shape'));
 ok(partialCase(partial,{...attempt,snapshot:validSnapshot}).issues.some(x=>x.message==='partial quote attached to nonfailed retry or complete snapshot'));
 const staleCase=(q,signal=100,end=100100)=>{
  const x=make({...attempt,...q,status:'stale_or_late',snapshot:q,attemptFinishedAtMs:end},{status:'error'});
  x.T.close=1796500000;x.T.signal=signal;return auditRetryEvidence(x);
 };
 ok(staleCase(validSnapshot).issues.some(x=>x.message==='usable snapshot mislabeled stale or late'));
 ok(!staleCase({...validSnapshot,bookAt:131,bookRequestAt:131},100,131100).issues.some(x=>x.message==='usable snapshot mislabeled stale or late'));
 ok(!staleCase(validSnapshot,100,335000).issues.some(x=>x.message==='usable snapshot mislabeled stale or late'));
 ok(!staleCase({...validSnapshot,bookAt:99}).issues.some(x=>x.message==='usable snapshot mislabeled stale or late'));
 // Discarded complete snapshots still need the original raw depth and request timestamps.
 ok(staleCase({...validSnapshot,depthEvidence:undefined,bookAt:131,bookRequestAt:131},100,131100).issues.some(x=>x.message==='missing or invalid raw depth evidence: yes'));
 ok(staleCase({...validSnapshot,quoteRequestAt:undefined},100,335000).issues.some(x=>x.message==='invalid request chronology: quoteRequestAt'));
 ok(staleCase({...validSnapshot,bookAt:undefined},100,335000).issues.some(x=>x.message==='snapshot timestamp outside retry interval: bookAt'));
 ok(staleCase({...validSnapshot,quoteAt:101,bookAt:132,bookRequestAt:100},100,132100).issues.some(x=>x.message==='book request precedes quote response'));
 ok(staleCase({...validSnapshot,bookAt:131,bookRequestAt:131},100,131100).issues.length===0);
 // A later closed-market response vetoes an earlier usable one-sided quote.
 const earlier={...validSnapshot,sideAgrees:{yes:true,no:false}};
 const inactive={ticker:'T',status:'not_active',marketStatus:'closed',quoteRequestAt:101,quoteAt:101};
 const inactiveCase=make({...attempt,...earlier,snapshot:earlier},inactive);
 inactiveCase.T.close=1796500000;
 inactiveCase.T.execution.quoteSampling.attempts.push({...inactive,snapshot:inactive,attemptStartedAtMs:101000,attemptFinishedAtMs:101100});
 ok(auditRetryEvidence(inactiveCase).issues.length===0);
 const corruptInactive=structuredClone(inactiveCase);corruptInactive.T.execution.marketStatus='active';
 ok(auditRetryEvidence(corruptInactive).issues.some(x=>x.message==='terminal inactive snapshot not selected'));
 const fillInactive=structuredClone(inactiveCase);fillInactive.T.entries={directional:{state:'pending'}};
 ok(auditRetryEvidence(fillInactive).issues.some(x=>x.message==='filled position despite terminal inactive market'));
 const fakeInactive=structuredClone(inactiveCase);fakeInactive.T.execution.quoteSampling.attempts.pop();
 ok(auditRetryEvidence(fakeInactive).issues.some(x=>x.message==='selected inactive status lacks terminal snapshot'));
 const ignoredInactive=structuredClone(inactiveCase);ignoredInactive.T.execution={...earlier,quoteSampling:ignoredInactive.T.execution.quoteSampling};
 ok(auditRetryEvidence(ignoredInactive).issues.some(x=>x.message==='terminal inactive snapshot not selected'));
 const pausedInactive=structuredClone(inactiveCase);pausedInactive.T.execution={status:'paper_paused',reason:'remote_paper_pause',quoteSampling:pausedInactive.T.execution.quoteSampling};
 ok(auditRetryEvidence(pausedInactive).issues.length===0);
 return n;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.includes('--test'))console.log(JSON.stringify({assertions:testRetryEvidenceAudit()}));
 else {
  const ledger=JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'));
  const result=auditRetryEvidence(ledger.bankrollResearch500Sized.windows);
  console.log(JSON.stringify(result,null,2));if(result.issues.length)process.exitCode=1;
 }
}
