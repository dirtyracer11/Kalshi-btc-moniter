import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
// Read-only BTC15M coverage audit. A successful scan is not proof of a market or prediction.
// Published regular Thursday maintenance: https://help.kalshi.com/en/articles/13823807-what-are-trading-hours
// This is a schedule annotation, never proof that a specific market did not exist.
// Keep the raw coverage denominator and actual predictions unchanged.
const maintenanceClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function scheduledMaintenanceClose(close){
 if(!Number.isSafeInteger(close)||close%900!==0)return false;
 const parts=Object.fromEntries(maintenanceClock.formatToParts(new Date(close*1000)).map(p=>[p.type,p.value]));
 const minutes=Number(parts.hour)*60+Number(parts.minute);
 // Contracts closing 03:15 through 05:00 ET span the closed session.
 return parts.weekday==='Thu'&&minutes>180&&minutes<=300;
}
function maintenanceAnnotation(close,lastErrorAllFour404){
 return scheduledMaintenanceClose(close)?(lastErrorAllFour404?'schedule_consistent_404':'scheduled_interval_evidence_unconfirmed'):'outside_regular_maintenance';
}
function auditCoverageGaps(ledger) {
 if(ledger.paperOnly!==true)throw Error('Expected paper-only ledger');
 const c=ledger.predictionCoverage, roll=c?.rolling24h;
 if(!Number.isSafeInteger(c?.asOf)||!Number.isSafeInteger(c.start)||c.start>c.asOf||!Array.isArray(c.windows)||!roll)throw Error('Missing coverage evidence');
 const rows=c.windows.filter(w=>w.close>c.asOf-86400&&w.close<=c.asOf).sort((a,b)=>a.close-b.close);
 // Independently derive the eligible close grid; a self-consistent truncated
 // summary must not conceal missing windows.
 const first=Math.max(Math.ceil((c.start+600)/900)*900,(Math.floor((c.asOf-86400)/900)+1)*900);
 const lastClose=Math.floor(c.asOf/900)*900;
 const expectedCount=Math.max(0,Math.floor((lastClose-first)/900)+1);
 if(rows.length!==expectedCount||rows.some((w,i)=>w.close!==first+i*900))throw Error('Incomplete rolling close grid');
 const seen=new Set();let predicted=0;const gaps=[];
 for(const w of rows){
  if(!Number.isSafeInteger(w.close)||w.close%900||typeof w.ticker!=='string'||seen.has(w.close))throw Error('Invalid or duplicate window');
  seen.add(w.close);
  if(w.state==='predicted'){predicted++;continue;}
  if(w.state!=='missed')throw Error('Unknown coverage state');
  const d=ledger.decisions?.[w.ticker];
  const error=typeof d?.error==='string'?d.error:null;
  const explicit404=error!==null&&/^Error: Market and event lookup failed: Error: Both public hosts failed: Error: HTTP 404; Error: HTTP 404; Error: Both public hosts failed: Error: HTTP 404; Error: HTTP 404$/.test(error);
  const evidence={ticker:w.ticker,close:w.close,cause:w.cause??null,lastDecisionState:d?.state??null,firstSeen:d?.firstSeen??null,lastSeen:d?.lastSeen??null,recordedChecks:d?.checks??null,lastError:error,lastErrorAllFour404:explicit404,maintenance:maintenanceAnnotation(w.close,explicit404)};
  const last=gaps.at(-1);
  if(last&&w.close===last.endClose+900){last.endClose=w.close;last.windows.push(evidence);}
  else gaps.push({startClose:w.close,endClose:w.close,windows:[evidence]});
 }
 const missed=rows.length-predicted;
 const expectedMissed=rows.filter(w=>w.state==='missed').map(w=>w.ticker).sort();
 if(rows.length!==roll.expected||predicted!==roll.predicted||missed!==roll.missed||!Array.isArray(roll.missedTickers)||JSON.stringify([...roll.missedTickers].sort())!==JSON.stringify(expectedMissed))throw Error('Rolling coverage summary does not reconcile');
 const annotated=gaps.flatMap(g=>g.windows);
 const scheduleConsistent404=annotated.filter(w=>w.maintenance==='schedule_consistent_404').length;
 const scheduleUnconfirmed=annotated.filter(w=>w.maintenance==='scheduled_interval_evidence_unconfirmed').length;
 return {asOf:c.asOf,expected:rows.length,predicted,missed,maintenance:{scheduleConsistent404,scheduleUnconfirmed,otherMissed:missed-scheduleConsistent404-scheduleUnconfirmed,source:'https://help.kalshi.com/en/articles/13823807-what-are-trading-hours',limitation:'Schedule annotation only; no windows excluded from raw coverage.'},gaps,scanStats:ledger.scanStats??null,limitation:'Last recorded error only; check counts are not counts of identical HTTP responses. A 404 is not proof that a market never existed. No retrospective prediction or fill is created.'};
}
function testCoverageGaps(){
 let n=0;const ok=x=>{if(!x)throw Error('coverage gap assertion '+(n+1));n++};
 const t=1800000000,ticker=i=>'T'+i;
 const err='Error: Market and event lookup failed: Error: Both public hosts failed: Error: HTTP 404; Error: HTTP 404; Error: Both public hosts failed: Error: HTTP 404; Error: HTTP 404';
 const rows=[0,1,2,3,4].map(i=>({ticker:ticker(i),close:t+i*900,state:i===2?'predicted':'missed',cause:i===2?null:'direct_lookup_error'}));
 const ledger={paperOnly:true,predictionCoverage:{start:t-600,asOf:t+3600,windows:rows,rolling24h:{expected:5,predicted:1,missed:4,missedTickers:['T0','T1','T3','T4']}},decisions:{T0:{error:err,checks:60},T1:{error:'HTTP 404 and HTTP 429',checks:3}}};
 const before=JSON.stringify(ledger),r=auditCoverageGaps(ledger);
 ok(r.expected===5&&r.predicted===1&&r.missed===4);
 ok(r.gaps.length===2&&r.gaps[0].windows.length===2&&r.gaps[1].windows.length===2);
 ok(r.gaps[0].windows[0].lastErrorAllFour404===true);
 ok(r.gaps[0].windows[0].recordedChecks===60);
 ok(r.gaps[0].windows[1].lastErrorAllFour404===false);
 ok(r.gaps[1].windows[0].lastError===null);
 ok(JSON.stringify(ledger)===before);
 const rejects=x=>{try{auditCoverageGaps(x);return false;}catch{return true;}};
 ok(rejects({...ledger,paperOnly:false}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,windows:[...rows,rows[0]]}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,rolling24h:{...ledger.predictionCoverage.rolling24h,missed:3}}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,rolling24h:{...ledger.predictionCoverage.rolling24h,missedTickers:['T0','T1','T2','T4']}}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,windows:rows.map((w,i)=>i===0?{...w,state:'pending'}:w)}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,windows:rows.slice(1),rolling24h:{expected:4,predicted:1,missed:3,missedTickers:['T1','T3','T4']}}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,windows:rows.filter((_,i)=>i!==1),rolling24h:{expected:4,predicted:1,missed:3,missedTickers:['T0','T3','T4']}}}));
 ok(rejects({...ledger,predictionCoverage:{...ledger.predictionCoverage,start:undefined}}));
 const ts=s=>Date.parse(s)/1000;
 ok(!scheduledMaintenanceClose(ts('2026-12-10T08:00:00Z')));
 ok(scheduledMaintenanceClose(ts('2026-12-10T08:15:00Z')));
 ok(scheduledMaintenanceClose(ts('2026-12-10T10:00:00Z')));
 ok(!scheduledMaintenanceClose(ts('2026-12-10T10:15:00Z')));
 ok(scheduledMaintenanceClose(ts('2026-07-09T07:15:00Z')));
 ok(!scheduledMaintenanceClose(ts('2026-07-09T06:15:00Z')));
 ok(!scheduledMaintenanceClose(ts('2026-12-09T08:15:00Z')));
 ok(!scheduledMaintenanceClose(ts('2026-12-10T08:16:00Z')));
 ok(maintenanceAnnotation(ts('2026-12-10T08:15:00Z'),true)==='schedule_consistent_404');
 ok(maintenanceAnnotation(ts('2026-12-10T08:15:00Z'),false)==='scheduled_interval_evidence_unconfirmed');
 ok(r.maintenance.scheduleConsistent404+r.maintenance.scheduleUnconfirmed+r.maintenance.otherMissed===r.missed);
 ok(!scheduledMaintenanceClose(NaN));
 return n;
}

export {auditCoverageGaps,testCoverageGaps,scheduledMaintenanceClose};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.includes('--test'))console.log(JSON.stringify({coverageGapAssertions:testCoverageGaps()}));
 else console.log(JSON.stringify(auditCoverageGaps(JSON.parse(readFileSync(process.argv[2]??'research-status/live-paper.json','utf8'))),null,2));
}
