// Descriptive multi-horizon Bitcoin spot research; no orders or contract signals.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
const path='research-status/spot-horizons.json';
const horizons=[1,3,5,15];
const state=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):{version:1,source:'Coinbase BTC-USD closed one-minute candles',rows:{},paperOnly:true};
const now=Math.floor(Date.now()/60000)*60;
const url=new URL('https://api.exchange.coinbase.com/products/BTC-USD/candles');
url.searchParams.set('granularity','60');
url.searchParams.set('start',new Date((now-240*60)*1000).toISOString());
url.searchParams.set('end',new Date(now*1000).toISOString());
const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
if(!r.ok)throw Error('spot HTTP '+r.status);
const raw=await r.json();
for(const row of raw){const [t,low,high,open,close,volume]=row;if(Number.isInteger(t)&&t+60<=now&&[low,high,open,close,volume].every(Number.isFinite)&&close>0)state.rows[t]={close,volume};}
const times=Object.keys(state.rows).map(Number).sort((a,b)=>a-b);
const stats={};
for(const h of horizons){let n=0,sum=0,sq=0,up=0,down=0,flat=0;for(const t of times){const a=state.rows[t],b=state.rows[t+h*60];if(!b)continue;const ret=Math.log(b.close/a.close);n++;sum+=ret;sq+=ret*ret;if(ret>0)up++;else if(ret<0)down++;else flat++;}stats[h]={observations:n,up,down,flat,meanLogReturn:n?sum/n:null,rmsLogReturn:n?Math.sqrt(sq/n):null};}
state.summary={updatedAt:new Date().toISOString(),candles:times.length,horizons:stats,limitations:'Overlapping spot observations are not independent. Not Kalshi or Polymarket contract outcomes. No 30-second observations from minute candles.'};
writeFileSync(path,JSON.stringify(state,null,2)+'\n');
console.log(JSON.stringify(state.summary));
