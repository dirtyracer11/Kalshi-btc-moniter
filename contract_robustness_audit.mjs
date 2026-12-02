// Paper-only robustness audit of chronological backtest JSON. No orders or network.
function audit(report){
  const {quality:q,development:d,holdout:h}=report;
  if(!d||!h||!q||!q.requestedRangeVerified)throw Error("Explicit chronological report and coverage required");
  if(!(Date.parse(d.start)<Date.parse(d.end)&&d.end===h.start&&Date.parse(h.start)<Date.parse(h.end)))throw Error("Invalid chronology");
  if(!Number.isInteger(d.expectedWindows)||!Number.isInteger(h.expectedWindows)||d.expectedWindows+h.expectedWindows!==q.expectedWindows||d.validWindows+h.validWindows!==q.valid)throw Error("Inconsistent counts");
  const policy={minimumCoverage:.95,minimumHoldoutWindows:500,minimumTradesPerPartition:100,slippageScenarios:[1,3],requiresPositiveAfterExpensesInBothPartitions:true};
  const coverageOK=[d,h].every(p=>Number.isInteger(p.validWindows)&&p.validWindows>=0&&p.validWindows<=p.expectedWindows&&p.validWindows/p.expectedWindows>=policy.minimumCoverage);
  const entries={};
  for(const name of Object.keys(d.results)){
    if(name==="noTrade")continue;
    const perScenario={};
    for(const slip of policy.slippageScenarios){
      const a=d.results[name]?.[slip],b=h.results[name]?.[slip];
      for(const [p,v] of [[d,a],[h,b]])if(!v||!Number.isInteger(v.trades)||v.trades<0||v.trades>p.validWindows||!Number.isFinite(v.afterOverheadUsd))throw Error("Invalid strategy metrics: "+name);
      perScenario[slip]={developmentNet:a.afterOverheadUsd,holdoutNet:b.afterOverheadUsd,combinedNetApprox:Math.round((a.afterOverheadUsd+b.afterOverheadUsd)*100)/100,developmentTrades:a.trades,holdoutTrades:b.trades,bothPositive:a.afterOverheadUsd>0&&b.afterOverheadUsd>0};
    }
    const reasons=[];
    if(!coverageOK)reasons.push("insufficient coverage");
    if(h.validWindows<policy.minimumHoldoutWindows)reasons.push("holdout too small");
    for(const slip of policy.slippageScenarios){
      const x=perScenario[slip];
      if(Math.min(x.developmentTrades,x.holdoutTrades)<policy.minimumTradesPerPartition)reasons.push("too few trades at "+slip+" cent slippage");
      if(!x.bothPositive)reasons.push("nonpositive net in one or both partitions at "+slip+" cent slippage");
    }
    entries[name]={scenarios:perScenario,eligibleForFurtherPaperResearch:reasons.length===0,reasons};
  }
  return {policy,coverageOK,eligible:Object.keys(entries).filter(k=>entries[k].eligibleForFurtherPaperResearch),entries,profitabilityVerified:false,liveTradingAllowed:false,limitations:["Post-hoc audit, not an independent confirmation or statistical significance test","Rounded partition nets summed approximately","Passing only permits further paper research; new untouched dates and realistic fills still required"]};
}
function selftest(){
 let n=0;const check=(x)=>{if(!x)throw Error("Test "+(n+1));n++};
 const metrics=(net=3,trades=100)=>({afterOverheadUsd:net,trades});
 const p=(start,end)=>({start,end,expectedWindows:600,validWindows:590,results:{model:{1:metrics(),3:metrics()}}});
 const make=()=>({quality:{requestedRangeVerified:true,expectedWindows:1200,valid:1180},development:p("2026-01-01","2026-01-07"),holdout:p("2026-01-07","2026-01-13")});
 let r=make();check(audit(r).eligible[0]==="model");check(!audit(r).liveTradingAllowed);
 r=make();r.development.results.model[1]=metrics(-2);check(audit(r).eligible.length===0);check(audit(r).entries.model.scenarios[1].combinedNetApprox===1);
 r=make();r.holdout.results.model[3]=metrics(0);check(audit(r).eligible.length===0);
 r=make();r.holdout.results.model[1]=metrics(3,99);check(audit(r).eligible.length===0);
 r=make();r.holdout.validWindows=480;r.quality.valid=1070;check(audit(r).eligible.length===0);check(!audit(r).coverageOK);
 r=make();r.holdout.start="2026-01-06";try{audit(r);throw Error("not rejected")}catch(e){check(e.message==="Invalid chronology")}
 r=make();r.quality.valid=2;try{audit(r);throw Error("not rejected")}catch(e){check(e.message==="Inconsistent counts")}
 r=make();r.holdout.results.model[1]=metrics(NaN);try{audit(r);throw Error("not rejected")}catch(e){check(e.message.startsWith("Invalid strategy metrics"))}
 return n;
}
import {readFileSync,writeFileSync} from 'node:fs';
if(process.argv[2]==='test') console.log(JSON.stringify({assertionsPassed:selftest()}));
else { const report=JSON.parse(readFileSync(process.argv[2],'utf8')); const result=audit(report); const json=JSON.stringify(result,null,2)+'\n'; if(process.argv[3])writeFileSync(process.argv[3],json); console.log(json); }
