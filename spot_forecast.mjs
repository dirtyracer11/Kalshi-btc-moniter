// Descriptive spot benchmark; no orders or contract pricing.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const horizons=[1,3,5,15];
const direction=(a,b)=>b>a?'up':b<a?'down':'flat';
export function update(source,state,at){
 const times=Object.keys(source.rows).map(Number).filter(t=>t+60<=at).sort((a,b)=>a-b);
 const price=t=>t+60<=at?source.rows[t]?.close:undefined;
 const stats={};
 for(const h of horizons){
  let n=0,correct=0,upCorrect=0,downCorrect=0;
  for(const t of times){
   if(!price(t-60)||!price(t)||!price(t+h*60))continue;
   const prediction=direction(price(t-60),price(t)),actual=direction(price(t),price(t+h*60));
   n++;correct+=Number(prediction===actual);upCorrect+=Number(actual==='up');downCorrect+=Number(actual==='down');
  }
  stats[h]={n,correct,upCorrect,downCorrect,classification:'retrospective fixed benchmark'};
 }
 state.version=2;
 for(const x of Object.values(state.forward)){
  x.targetCloseAt=x.target+60;x.leadSeconds=x.targetCloseAt-x.createdAt;
  x.timingClass=x.leadSeconds>=x.horizonMinutes*60?'full_horizon':'short_lead_legacy';
  if(x.outcome||x.leadSeconds<=0||at<x.targetCloseAt||!price(x.target))continue;
  x.outcome=direction(x.referencePrice,price(x.target));x.correct=x.prediction===x.outcome;x.scoredAt=at;
 }
 const latest=times.at(-1);
 if(latest&&price(latest-60)&&price(latest)&&at<latest+120){
  for(const h of horizons){
   // Coinbase timestamps identify bucket starts. Round the issue time up
   // to a minute boundary, then target the first full-horizon close.
   const target=Math.ceil(at/60)*60+(h-1)*60,key='v2:'+latest+':'+h;
   if(state.forward[key])continue;
   state.forward[key]={horizonMinutes:h,reference:latest,referencePrice:price(latest),target,targetCloseAt:target+60,
    leadSeconds:target+60-at,timingClass:'full_horizon',createdAt:at,prediction:direction(price(latest-60),price(latest))};
  }
 }
 function count(h,kind){
  const rows=Object.values(state.forward).filter(x=>x.horizonMinutes===h&&x.timingClass===kind),done=rows.filter(x=>x.outcome);
  const leads=rows.map(x=>x.leadSeconds);
  return {recorded:rows.length,settled:done.length,correct:done.filter(x=>x.correct).length,
   minLeadSeconds:leads.length?Math.min(...leads):null,maxLeadSeconds:leads.length?Math.max(...leads):null};
 }
 state.summary={updatedAt:new Date(at*1000).toISOString(),historical:stats,
  forward:Object.fromEntries(horizons.map(h=>[h,count(h,'full_horizon')])),
  shortLeadLegacy:Object.fromEntries(horizons.map(h=>[h,count(h,'short_lead_legacy')])),
  limitations:'Descriptive persistence benchmark. New forecasts target the first candle close at least the stated horizon after issue. Hourly sampling is sparse. Spot directions are not contract outcomes or executable P&L.'};
 return state;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const source=JSON.parse(readFileSync('research-status/spot-horizons.json','utf8'));
 const path='research-status/spot-forecast.json';
 const state=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{forward:{},paperOnly:true};
 update(source,state,Math.floor(Date.now()/1000));
 writeFileSync(path,JSON.stringify(state,null,2)+'\n');console.log(JSON.stringify(state.summary));
}
