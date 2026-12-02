function research(archives){
 const cut=Date.parse("2026-12-01T00:00:00Z")/1000, fresh=Date.parse(archives[2].requestedStart)/1000;
 const clamp=p=>Math.max(.005,Math.min(.995,p)),sig=z=>1/(1+Math.exp(-z)),logit=p=>Math.log(p/(1-p)),mean=x=>x.reduce((a,b)=>a+b,0)/x.length;
 const num=x=>{if(x==null||x===""||!Number.isFinite(+x))throw Error("numeric");return +x};
 const rows=archives.flatMap(a=>{if(a.source!=="actual Kalshi KXBTC15M settlements and historical quote candles"||a.errors.length||a.expectedWindows!==a.records.length)throw Error("archive coverage");return a.records}).map(r=>{
 let m=r.market,t=Date.parse(m.close_time)/1000,settled=Date.parse(m.settlement_ts)/1000;
 if(r.ticker!==m.ticker||!m.ticker.startsWith("KXBTC15M-")||!["yes","no"].includes(m.result)||!["settled","finalized"].includes(m.status)||!Number.isFinite(settled)||settled<t||m.is_provisional)throw Error("settlement");
 const q=off=>{let cc=r.candles.filter(c=>c.end_period_ts===t-off);if(cc.length!==1)throw Error("candle");let c=cc[0],bid=num(c.yes_bid.close_dollars),ask=num(c.yes_ask.close_dollars);if(bid<0||bid>ask||ask>1)throw Error("quote");return {bid,ask,mid:(bid+ask)/2}};
 return {t,settled,ticker:m.ticker,y:+(m.result==="yes"),s:q(600),e:q(540),early:q(720)};
 }).sort((a,b)=>a.t-b.t);
 if(new Set(rows.map(r=>r.ticker)).size!==rows.length||rows.some((r,i)=>r.t%900||(i&&r.t!==rows[i-1].t+900)))throw Error("noncontiguous");
 const derived=rows.slice(1).map((r,i)=>{const prev=rows[i],p=clamp(r.s.mid),theta=2*Math.PI*((r.t-600)%86400)/86400;return {...r,p,clock:[1,(p-.5)*Math.sin(theta),(p-.5)*Math.cos(theta)],lagSurprise:prev.settled<=r.t-600?[1,prev.y-prev.s.mid,(prev.y-prev.s.mid)*(p-.5)]:null}});
 const kinds=["clock","lagSurprise"];
 const fee=c=>Math.ceil(7*c*(100-c)/10000),ask=(q,side)=>Math.ceil(100*(side?q.ask:1-q.bid)-1e-9);
 return {paperOnly:true,exploratory:true,archiveRows:rows.length,results:kinds.map(kind=>{
 const usable=derived.filter(r=>r[kind]),train=usable.filter(r=>r.t<=cut-3600&&r.settled<cut),test=usable.filter(r=>r.t>cut);
 const mu=train[0][kind].map((_,i)=>i?mean(train.map(r=>r[kind][i])):0),sd=mu.map((m,i)=>i?Math.max(1e-8,Math.sqrt(mean(train.map(r=>(r[kind][i]-m)**2)))):1),x=r=>r[kind].map((v,i)=>(v-mu[i])/sd[i]),w=[0,0,0];
 for(let j=0;j<500;j++){let g=[0,0,0];for(let r of train){let f=x(r),err=sig(logit(r.p)+f.reduce((a,b,i)=>a+b*w[i],0))-r.y;for(let i=0;i<3;i++)g[i]+=err*f[i]/train.length}for(let i=0;i<3;i++)w[i]-=.1*(g[i]+.15*w[i]);}
 function score(data,model,slip,start){let fills=0,wins=0,submitted=0,fees=0,net=0,peak=0,dd=0,brier=0,correct=0,logloss=0;for(let r of data){let p=model?clamp(sig(logit(r.p)+x(r).reduce((a,b,i)=>a+b*w[i],0))):r.p;brier+=(p-r.y)**2;correct+=+(+(p>=.5)===r.y);logloss-=r.y*Math.log(p)+(1-r.y)*Math.log(1-p);let c=[0,1].map(side=>{let limit=ask(r.s,side)+1;return {side,limit,edge:(side?p:1-p)-(limit+fee(limit))/100}}).filter(c=>c.limit>0&&c.limit<100&&c.edge>=.03).sort((a,b)=>b.edge-a.edge)[0];if(!c)continue;submitted++;if(ask(r.e,c.side)+slip>c.limit)continue;let win=+(c.side===r.y),f=fee(c.limit);fills++;wins+=win;fees+=f;net+=100*win-c.limit-f;peak=Math.max(peak,net);dd=Math.max(dd,peak-net)}
 const overhead=27*12*(data.at(-1).t-start)/86400/365.2425;if(wins>fills||fills>submitted||submitted>data.length)throw Error("accounting");return {evaluated:data.length,correct,brier:brier/data.length,logloss:logloss/data.length,submitted,fills,wins,losses:fills-wins,feesUsd:fees/100,afterFeesUsd:net/100,overheadUsd:overhead,afterOverheadUsd:net/100-overhead,drawdownUsd:dd/100}}
 return {kind,training:train.length,trainingLast:new Date(train.at(-1).t*1000).toISOString(),weights:w,mu,sd,full:{market:score(test,false,1,cut),model:score(test,true,1,cut),stress:score(test,true,3,cut)},fresh:{market:score(test.filter(r=>r.t>fresh),false,1,fresh),model:score(test.filter(r=>r.t>fresh),true,1,fresh)}}})};
}
import {readFileSync,writeFileSync} from 'node:fs';
const args=process.argv.slice(2);writeFileSync(args[3],JSON.stringify(research(args.slice(0,3).map(p=>JSON.parse(readFileSync(p,'utf8')))),null,2)+'\n');
