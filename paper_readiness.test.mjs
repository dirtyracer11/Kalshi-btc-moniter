import test from 'node:test';
import assert from 'node:assert/strict';
import {paperReadiness} from './paper_readiness.mjs';

const at=2000;
const good=()=>({paperOnly:true,errors:[],summary:{updatedAt:1970,reconciledPaperAccounts:{accounts:15}},
 paperCompetition:{paperOnly:true,accounts:Array(12).fill({})},
 predictionCoverage:{rolling24h:{expected:96,predicted:96,missed:0,latePredictions:0}}});
test('queued or superseded run does not override a fresh verified checkpoint',()=>{
 for(const workflowStatus of ['pending','cancelled']){
  const s=paperReadiness(good(),{at,workflowStatus});
  assert.equal(s.samplerState,'healthy');
  assert.equal(s.workflowStatus,workflowStatus);
  assert.equal(s.realMoneyReadiness,'not_assessed_by_ledger');
 }
});
test('a running workflow does not make a stale ledger healthy',()=>{
 const l=good();l.summary.updatedAt=1000;
 assert.equal(paperReadiness(l,{at,workflowStatus:'in_progress'}).samplerState,'stale');
});
test('checks account reconciliation, scan errors, coverage gaps and timestamps',()=>{
 const l=good();l.summary.reconciledPaperAccounts=null;l.errors=[{}];
 l.predictionCoverage.rolling24h={expected:96,predicted:95,missed:1,latePredictions:0};
 assert.deepEqual(paperReadiness(l,{at}).issues,[
  'account_reconciliation_unverified','coverage_gap','latest_scan_errors']);
 l.summary.updatedAt=at+5;
 assert.ok(paperReadiness(l,{at}).issues.includes('invalid_checkpoint_timestamp'));
});
