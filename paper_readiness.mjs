// Read-only paper health check. Workflow queue status is context, not a heartbeat.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const integers=(...v)=>v.every(Number.isSafeInteger);
export function paperReadiness(ledger, {at, staleAfterSeconds=720, workflowStatus=null, monthlyUsd=27}={}){
 const summary=ledger?.summary, coverage=ledger?.predictionCoverage?.rolling24h;
 const amounts=ledger?.paperCompetition, integrity=summary?.reconciledPaperAccounts;
 const age=integers(at,summary?.updatedAt)&&at>=summary.updatedAt ? at-summary.updatedAt : null;
 const validCoverage=integers(coverage?.predicted,coverage?.expected,coverage?.missed,coverage?.latePredictions)
  &&coverage.expected===96&&coverage.predicted>=0&&coverage.predicted<=96
  &&coverage.predicted+coverage.missed===96&&coverage.latePredictions>=0;
 const issues=[];
 if(ledger?.paperOnly!==true||amounts?.paperOnly!==true)issues.push('paper_mode_unverified');
 if(age===null)issues.push('invalid_checkpoint_timestamp');
 else if(age>staleAfterSeconds)issues.push('stale_checkpoint');
 if(amounts?.accounts?.length!==12||integrity?.accounts!==15)issues.push('account_reconciliation_unverified');
 if(!validCoverage)issues.push('coverage_unverified');
 else if(coverage.missed||coverage.latePredictions)issues.push('coverage_gap');
 if(!Array.isArray(ledger?.errors))issues.push('scan_errors_unverified');
 else if(ledger.errors.length)issues.push('latest_scan_errors');
 const a=ledger?.bankrollResearchLargeTicket?.summary?.accounts?.directional;
 return {
  asOf:summary?.updatedAt??null,checkpointAgeSeconds:age,staleAfterSeconds,
  samplerState:issues.includes('stale_checkpoint')?'stale':issues.length?'degraded':'healthy',
  issues,workflowStatus,paperPaused:summary?.paperEntriesPaused??null,
  lastPaperGate:ledger?.lastPaperGate??null,coverage:validCoverage?coverage:null,
  competitionAccounts:amounts?.accounts?.length??null,reconciledAccounts:integrity?.accounts??null,
  latestSettledAccuracy:summary?.latest96SettledScoring??null,
  largeOnlyDirectional:integers(a?.settledAfterFeesCents,a?.wins,a?.losses,a?.pending)
   ? {afterSimulatedFeesUsd:a.settledAfterFeesCents/100,wins:a.wins,losses:a.losses,pending:a.pending}:null,
  monthlyOperatingCostAssumptionUsd:monthlyUsd,
  comparisonOverheadUsd:amounts?.standaloneOverheadUsd??null,
  androidQuoteFreshness:'not_assessed_by_ledger',realMoneyReadiness:'not_assessed_by_ledger',
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [file='research-status/live-paper.json',atArg,workflowStatus]=process.argv.slice(2);
 const ledger=JSON.parse(readFileSync(file,'utf8'));
 const {total:monthlyUsd}=JSON.parse(readFileSync(new URL('./operating_costs.json',import.meta.url),'utf8'));
 const at=atArg===undefined?Math.floor(Date.now()/1000):Number(atArg);
 const status=paperReadiness(ledger,{at,workflowStatus,monthlyUsd});
 console.log(JSON.stringify(status,null,2));
 if(status.samplerState!=='healthy')process.exitCode=1;
}
