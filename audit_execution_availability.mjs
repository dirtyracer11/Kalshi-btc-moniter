// Read-only prospective execution evidence diagnostic; never creates fills.
export function executionDiagnostics(ledger) {
 const b=ledger.bankrollResearch;
 const out={windows:0,validQuotes:0,missingRawAsks:0,bothDepth:0,yesOnlyDepth:0,noOnlyDepth:0,neitherDepth:0,invalidDepth:0,rawAskComplete:0,signalToLiveAskMovesCents:[],directional:{settled:0,wins:0,costCents:0,feesCents:0,payoutCents:0,depthRejected:0,rejectedSettled:0,rejectedCorrect:0},rawDepthLevelsAvailable:0};
 for(const w of Object.values(b.windows)){
  out.windows++;const q=w.execution,e=w.entries.directional;
  if(q?.status==='ok'){
   out.validQuotes++;if(q.rawAsks)out.rawAskComplete++;else out.missingRawAsks++;
   if(Array.isArray(q.depthEvidence?.bids?.yes?.levels)&&Array.isArray(q.depthEvidence?.bids?.no?.levels))out.rawDepthLevelsAvailable++;
   const y=q.depth?.yes,n=q.depth?.no;
   if(!Number.isFinite(y)||!Number.isFinite(n)||y<0||n<0)out.invalidDepth++;
   else if(y>=1&&n>=1)out.bothDepth++;
   else if(y>=1)out.yesOnlyDepth++;
   else if(n>=1)out.noOnlyDepth++;
   else out.neitherDepth++;
   if(Number.isFinite(q.rawAsks?.yes)&&Number.isFinite(w.signalQuote?.signalYesAsk))out.signalToLiveAskMovesCents.push(Math.round((q.rawAsks.yes-w.signalQuote.signalYesAsk)*10000)/100);
  }
  const d=out.directional;
  if(e.reason==='insufficient_depth'){d.depthRejected++;if(w.outcome){d.rejectedSettled++;d.rejectedCorrect+=Number(e.side===w.outcome);}}
  if(e.state==='settled'){d.settled++;d.wins+=Number(e.win);d.costCents+=e.costCents;d.feesCents+=e.feeCents;d.payoutCents+=e.payoutCents;}
 }
 const d=out.directional;d.realizedPnlCents=d.payoutCents-d.costCents-d.feesCents;d.realizedCostBreakEvenRate=d.settled?(d.costCents+d.feesCents)/(100*d.settled):null;
 out.limitation='Stored aggregate depth is not independent raw orderbook evidence. Rejected prediction accuracy is diagnostic only; no retrospective entries or assumed proceeds. Realized cost break-even is descriptive, not a forward estimate.';
 return out;
}
export function selfTest(){
 const sample={bankrollResearch:{windows:{a:{execution:{status:'ok',depth:{yes:1,no:0},rawAsks:{yes:.7},depthEvidence:{bids:{yes:{levels:[]},no:{levels:[]}}}},signalQuote:{signalYesAsk:.69},entries:{directional:{state:'settled',win:true,costCents:71,feeCents:2,payoutCents:100}}},b:{execution:{status:'ok',depth:{yes:0,no:1}},entries:{directional:{state:'no_fill',reason:'insufficient_depth',side:'yes'}},outcome:'yes'},c:{execution:{status:'ok',depth:{yes:1,no:1}},entries:{directional:{state:'pending'}}},d:{execution:{status:'ok',depth:{yes:0,no:0}},entries:{directional:{state:'no_fill'}}},e:{execution:{status:'ok',depth:{yes:-1,no:0}},entries:{directional:{state:'no_fill'}}},f:{execution:{status:'error'},entries:{directional:{state:'no_fill'}}}}}};
 const before=JSON.stringify(sample),z=executionDiagnostics(sample),d=z.directional;
 const checks=[z.windows===6,z.rawDepthLevelsAvailable===1,z.validQuotes===5,z.rawAskComplete===1,z.missingRawAsks===4,z.yesOnlyDepth===1,z.noOnlyDepth===1,z.bothDepth===1,z.neitherDepth===1,z.invalidDepth===1,z.signalToLiveAskMovesCents[0]===1,d.settled===1,d.realizedPnlCents===27,d.realizedCostBreakEvenRate===.73,d.depthRejected===1,d.rejectedCorrect===1,JSON.stringify(sample)===before];
 if(checks.some(x=>!x))throw Error('diagnostic self-test failed '+checks.map(Number));return checks.length;
}
