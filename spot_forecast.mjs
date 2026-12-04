// Offline descriptive forecast benchmark; no order placement or contract pricing.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
const source=JSON.parse(readFileSync('research-status/spot-horizons.json','utf8'));
const path='research-status/spot-forecast.json';
const state=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{version:1,forward:{},paperOnly:true};
const times=Object.keys(source.rows).map(Number).sort((a,b)=>a-b);
const price=t=>source.rows[t]?.close;
const horizons=[1,3,5,15];
const direction=(a,b)=>b>a?'up':b<a?'down':'flat';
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
const at=Math.floor(Date.now()/1000);
for(const x of Object.values(state.forward)){
 if(x.outcome||at<x.target+60||!price(x.target))continue;
 x.outcome=direction(x.referencePrice,price(x.target));x.correct=x.prediction===x.outcome;x.scoredAt=at;
}
const latest=times.at(-1);
if(latest&&price(latest-60)&&at>=latest+60&&at<latest+120){
 for(const h of horizons){const target=latest+h*60,key=latest+':'+h;if(at>=target+60||state.forward[key])continue;
 state.forward[key]={horizonMinutes:h,reference:latest,referencePrice:price(latest),target,createdAt:at,prediction:direction(price(latest-60),price(latest))};}
}
state.summary={updatedAt:new Date().toISOString(),historical:stats,forward:Object.fromEntries(horizons.map(h=>{const rows=Object.values(state.forward).filter(x=>x.horizonMinutes===h),done=rows.filter(x=>x.outcome);return [h,{recorded:rows.length,settled:done.length,correct:done.filter(x=>x.correct).length}]})),limitations:'Fixed descriptive persistence benchmark, no fitted model. Hourly sampling is sparse. Spot price directions are not contract outcomes or executable P&L.'};
writeFileSync(path,JSON.stringify(state,null,2)+'\n');console.log(JSON.stringify(state.summary));
