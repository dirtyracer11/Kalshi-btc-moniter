// Kalshi docs: https://docs.kalshi.com/websockets/orderbook-updates
// Offline integrity helper only; use REST until authenticated stream and reconnect validation pass.
function bookIntegrityModule(){
 // Single-market, unconflated subscription. No network or trading capabilities.
 function fixed(s,places,signed=false){
  if(typeof s!=='string'||!(signed?/^-?\d+(?:\.\d+)?$/:/^\d+(?:\.\d+)?$/).test(s))throw Error('invalid decimal');
  const [a,b='']=s.replace(/^-/, '').split('.');if(b.length>places)throw Error('excess precision');
  const x=Number(a)*10**places+Number(b.padEnd(places,'0'));if(!Number.isSafeInteger(x))throw Error('unsafe decimal');return s.startsWith('-')?-x:x;
 }
 const init=ticker=>({ticker,generation:0,sid:null,seq:null,clock:null,receivedAt:null,ready:false,reason:'not_connected',yes:{},no:{}});
 function reconnect(s){s.generation++;s.sid=null;s.seq=null;s.clock=null;s.snapshotClock=null;s.receivedAt=null;s.ready=false;s.reason='awaiting_snapshot';s.yes={};s.no={};return s.generation;}
 function invalidate(s,reason){s.ready=false;s.reason=reason;return false;}
 function apply(s,generation,event,receivedAt){
  if(generation!==s.generation)return false;
  if(!Number.isSafeInteger(receivedAt)||receivedAt<0)return invalidate(s,'invalid_receive_time');
  if(!['orderbook_snapshot','orderbook_delta'].includes(event?.type))return false;
  const m=event.msg;
  if(m?.market_ticker!==s.ticker||!Number.isSafeInteger(event.sid)||!Number.isSafeInteger(event.seq)||!Number.isSafeInteger(m.clock))return invalidate(s,'invalid_identity_or_sequence');
  if(s.sid!==null&&event.sid!==s.sid)return invalidate(s,'subscription_changed');
  if(s.seq!==null&&event.seq<=s.seq)return false;
  // Do not let a newer sequence silently rewind either accepted clock.
  if(s.receivedAt!==null&&receivedAt<s.receivedAt)return invalidate(s,'receive_time_regression');
  if(s.clock!==null&&m.clock<s.clock)return invalidate(s,'clock_regression');
  try{
   if(event.type==='orderbook_snapshot'){
    const sides={};for(const side of ['yes','no']){
     const rows=m[side+'_dollars_fp'];if(!Array.isArray(rows))throw Error('missing_snapshot_side');
     const levels={};for(const row of rows){if(!Array.isArray(row)||row.length!==2)throw Error('invalid_level');const p=fixed(row[0],4),q=fixed(row[1],2);if(p<0||p>10000||q<=0||Object.hasOwn(levels,p))throw Error('invalid_or_duplicate_level');levels[p]=q;}
     sides[side]=levels;
    }
    Object.assign(s,sides,{sid:event.sid,seq:event.seq,clock:m.clock,receivedAt,ready:true,reason:null});return true;
   }
   if(!s.ready)return false;
   if(event.seq!==s.seq+1)return invalidate(s,'sequence_gap');
   if(m.clock<s.clock||m.clock===s.clock&&s.snapshotClock===m.clock)return invalidate(s,'clock_regression');
   if(!['yes','no'].includes(m.side))throw Error('invalid_side');
   const p=fixed(m.price_dollars,4),delta=fixed(m.delta_fp,2,true),next=(s[m.side][p]??0)+delta;
   if(p<0||p>10000||!Number.isSafeInteger(next)||next<0)throw Error('negative_or_invalid_level');
   if(next===0)delete s[m.side][p];else s[m.side][p]=next;
   Object.assign(s,{seq:event.seq,clock:m.clock,receivedAt});return true;
  }catch(e){return invalidate(s,String(e));}
 }
 function snapshot(s,generation,event,at){const ok=apply(s,generation,event,at);if(ok&&event.type==='orderbook_snapshot')s.snapshotClock=event.msg.clock;return ok;}
 function usable(s,now,maxAge=30000){return s.ready&&Number.isSafeInteger(now)&&now>=s.receivedAt&&now-s.receivedAt<=maxAge&&Object.keys(s.yes).length>0&&Object.keys(s.no).length>0;}
 const backoff=(attempt,retryAfterMs=0)=>Math.max(Math.min(60000,1000*2**Math.max(0,Math.min(10,attempt))),Number.isFinite(retryAfterMs)?Math.max(0,retryAfterMs):0);
 function test(){
  let n=0;const ok=x=>{if(!x)throw Error('book assertion '+(n+1));n++;};
  const s=init('T'),g=reconnect(s),ss=(seq,clock=10,yes=[['0.4000','10.00']],no=[['0.5900','9.00']])=>({type:'orderbook_snapshot',sid:2,seq,msg:{market_ticker:'T',clock,yes_dollars_fp:yes,no_dollars_fp:no}}),d=(seq,clock=11,delta='-2.50')=>({type:'orderbook_delta',sid:2,seq,msg:{market_ticker:'T',clock,side:'yes',price_dollars:'0.4000',delta_fp:delta}});
  ok(!snapshot(s,g,d(1),100));ok(snapshot(s,g,ss(2),101));ok(usable(s,102));ok(snapshot(s,g,d(3),103)&&s.yes[4000]===750);
  ok(!snapshot(s,g,d(3),104)&&s.yes[4000]===750);ok(snapshot(s,g,d(4,11,'-7.50'),105)&&!Object.hasOwn(s.yes,4000));
  ok(!snapshot(s,g,d(6,12),106)&&s.reason==='sequence_gap'&&!usable(s,106));ok(!snapshot(s,g,d(7,13),107));
  ok(snapshot(s,g,ss(8,14),108)&&s.yes[4000]===1000);ok(!usable(s,30109));ok(!snapshot(s,g,d(9,15,'-20.00'),109)&&!s.ready);
  const g2=reconnect(s);ok(!snapshot(s,g,ss(99),110));ok(snapshot(s,g2,ss(2,1),111));ok(snapshot(s,g2,ss(3,2,[],[]),112)&&!usable(s,112)&&Object.keys(s.yes).length===0);
  
  // A newer sequence must never make an older snapshot usable.
  const g3=reconnect(s);ok(s.snapshotClock===null);
  ok(snapshot(s,g3,ss(1,20),200));
  ok(!snapshot(s,g3,ss(2,19),201)&&s.reason==='clock_regression'&&!usable(s,201));
  ok(snapshot(s,g3,ss(3,21),202)&&usable(s,202));
  ok(!snapshot(s,g3,d(4,22),201)&&s.reason==='receive_time_regression'&&!usable(s,202));
  ok(snapshot(s,g3,ss(5,22),203)&&usable(s,203));
  ok(!snapshot(s,g3,ss(4,19),200)&&usable(s,203));
  const g4=reconnect(s);ok(s.snapshotClock===null&&snapshot(s,g4,ss(1,1),204)&&usable(s,204));
  ok(backoff(0)===1000&&backoff(3)===8000&&backoff(10)===60000&&backoff(2,90000)===90000);return n;
 }
 return {init,reconnect,apply:snapshot,usable,backoff,test};
}
const {init,reconnect,apply,usable,backoff,test}=bookIntegrityModule();
export {init,reconnect,apply,usable,backoff};
if(process.argv.includes('--test'))console.log(JSON.stringify({bookIntegrityAssertionsPassed:test()}));
