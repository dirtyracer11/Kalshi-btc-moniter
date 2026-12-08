// Kalshi docs: https://docs.kalshi.com/websockets/orderbook-updates
// Offline integrity helper only; use REST until authenticated stream and reconnect validation pass.
function bookIntegrityModule(){
 // Single-market, unconflated subscription. No network or trading capabilities.
 function fixed(s,places,signed=false){
  if(typeof s!=='string'||!(signed?/^-?\d+(?:\.\d+)?$/:/^\d+(?:\.\d+)?$/).test(s))throw Error('invalid decimal');
  const [a,b='']=s.replace(/^-/, '').split('.');if(b.length>places)throw Error('excess precision');
  const x=Number(a)*10**places+Number(b.padEnd(places,'0'));if(!Number.isSafeInteger(x))throw Error('unsafe decimal');return s.startsWith('-')?-x:x;
 }
 const init=ticker=>({ticker,generation:0,reconnectRequired:false,sid:null,seq:null,clock:null,snapshotClock:null,gapSeq:null,gapClock:null,gapReceivedAt:null,lastPayload:null,receivedAt:null,ready:false,reason:'not_connected',yes:{},no:{}});
 function reconnect(s){s.generation++;s.reconnectRequired=false;s.sid=null;s.seq=null;s.clock=null;s.snapshotClock=null;s.gapSeq=null;s.gapClock=null;s.gapReceivedAt=null;s.lastPayload=null;s.receivedAt=null;s.ready=false;s.reason='awaiting_snapshot';s.yes={};s.no={};return s.generation;}
 function invalidate(s,reason){s.ready=false;s.reason=reason;return false;}
 // Canonicalize object keys so harmless JSON key ordering is not a conflict.
 function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
 function apply(s,generation,event,receivedAt){
  if(s.generation===0||generation!==s.generation||s.reconnectRequired)return false;
  // A message identifying the current or first subscription with an unknown sequence cannot establish a
  // safe recovery floor. Require a new connection generation rather than
  // guessing its sequence or accepting an unverifiably newer snapshot.
  if(['orderbook_snapshot','orderbook_delta'].includes(event?.type)&&event?.msg?.market_ticker===s.ticker&&Number.isSafeInteger(event.sid)&&event.sid>=0&&(s.sid===null||event.sid===s.sid)&&(!Number.isSafeInteger(event.seq)||event.seq<0)){
   if(s.sid===null)s.sid=event.sid;
   s.reconnectRequired=true;return invalidate(s,'unknown_sequence_reconnect_required');
  }
  if(!Number.isSafeInteger(receivedAt)||receivedAt<0){
   // An unusable local receipt clock cannot erase independently valid
   // sequence or exchange clock evidence from an identified subscription, even before its first usable snapshot.
   const m=event?.msg;
   if(['orderbook_snapshot','orderbook_delta'].includes(event?.type)&&m?.market_ticker===s.ticker&&Number.isSafeInteger(event.sid)&&event.sid>=0&&(s.sid===null||event.sid===s.sid)&&Number.isSafeInteger(event.seq)&&event.seq>=0&&(s.seq===null||event.seq>=s.seq)){
    if(s.sid===null)s.sid=event.sid;
    s.gapSeq=Math.max(s.gapSeq??s.seq??event.seq,event.seq);
    s.gapClock=Math.max(s.gapClock??s.clock??0,Number.isSafeInteger(m.clock)&&m.clock>=0?m.clock:0);
    // Keep the last valid receipt floor; never synthesize a receipt time.
   }
   return invalidate(s,'invalid_receive_time');
  }
  if(!['orderbook_snapshot','orderbook_delta'].includes(event?.type))return false;
  const m=event.msg;
  // A malformed clock cannot erase a valid sequence, even before the first snapshot.
  // Only use independently valid identity, sequence and local receipt evidence.
  if(m?.market_ticker===s.ticker&&Number.isSafeInteger(event.sid)&&event.sid>=0&&(s.sid===null||event.sid===s.sid)&&Number.isSafeInteger(event.seq)&&event.seq>=0&&(!Number.isSafeInteger(m.clock)||m.clock<0)&&(s.seq===null||event.seq>=s.seq)){
   if(s.sid===null)s.sid=event.sid;
   s.gapSeq=Math.max(s.gapSeq??s.seq??event.seq,event.seq);
   s.gapClock=Math.max(s.gapClock??s.clock??0,s.clock??0);
   s.gapReceivedAt=Math.max(s.gapReceivedAt??s.receivedAt??receivedAt,receivedAt);
  }
  if(m?.market_ticker!==s.ticker||!Number.isSafeInteger(event.sid)||!Number.isSafeInteger(event.seq)||!Number.isSafeInteger(m.clock)||event.sid<0||event.seq<0||m.clock<0)return invalidate(s,'invalid_identity_or_sequence');
  if(s.sid!==null&&event.sid!==s.sid)return invalidate(s,'subscription_changed');
  // Bind the first identified subscription even before a usable snapshot.
  // Observed pre-snapshot deltas must establish a recovery floor.
  if(s.sid===null)s.sid=event.sid;
  const payload=JSON.stringify(canonical([event.type,event.sid,event.seq,m]));
  if(s.seq!==null&&event.seq<s.seq)return false;
  // After a gap, a delayed snapshot older than an already observed delta
  // cannot restore integrity. Only a newer full snapshot or reconnect may.
  if(s.gapSeq!==null){
   if(event.type==='orderbook_delta'){
    s.gapSeq=Math.max(s.gapSeq,event.seq);s.gapClock=Math.max(s.gapClock,m.clock);s.gapReceivedAt=Math.max(s.gapReceivedAt??s.receivedAt??receivedAt,receivedAt);return false;
   }
   if(event.seq<=s.gapSeq||m.clock<s.gapClock||receivedAt<(s.gapReceivedAt??0)){
    // Even a rejected full snapshot can establish a higher observed floor.
    s.gapSeq=Math.max(s.gapSeq,event.seq);s.gapClock=Math.max(s.gapClock,m.clock);s.gapReceivedAt=Math.max(s.gapReceivedAt??s.receivedAt??receivedAt,receivedAt);
    return invalidate(s,'snapshot_before_gap_high_water');
   }
  }
  // A rejected update (including a malformed snapshot) from the established
  // subscription still advances the recovery floor; older snapshots must not
  // hide observed updates.
  const rejectUpdate=reason=>{
   if(s.sid!==null&&(s.seq===null||event.seq>s.seq)){
    s.gapSeq=Math.max(s.gapSeq??s.seq??event.seq,event.seq);
    s.gapClock=Math.max(s.gapClock??s.clock??m.clock,m.clock);
    s.gapReceivedAt=Math.max(s.gapReceivedAt??s.receivedAt??receivedAt,receivedAt);
   }
   return invalidate(s,reason);
  };
  if(s.seq!==null&&event.seq===s.seq){
   if(payload===s.lastPayload)return false;
   // A conflicting duplicate can carry a newer exchange clock even at the
   // same sequence. Do not recover from a snapshot predating that evidence.
   s.gapSeq=Math.max(s.gapSeq??s.seq,event.seq);
   s.gapClock=Math.max(s.gapClock??s.clock,m.clock);
   s.gapReceivedAt=Math.max(s.gapReceivedAt??s.receivedAt??receivedAt,receivedAt);
   return invalidate(s,'conflicting_duplicate');
  }
  // Do not let a newer sequence silently rewind either accepted clock.
  if(s.receivedAt!==null&&receivedAt<s.receivedAt)return rejectUpdate('receive_time_regression');
  if(s.clock!==null&&m.clock<s.clock)return rejectUpdate('clock_regression');
  try{
   if(event.type==='orderbook_snapshot'){
    const sides={};for(const side of ['yes','no']){
     const rows=m[side+'_dollars_fp'];if(!Array.isArray(rows))throw Error('missing_snapshot_side');
     const levels={};for(const row of rows){if(!Array.isArray(row)||row.length!==2)throw Error('invalid_level');const p=fixed(row[0],4),q=fixed(row[1],2);if(p<0||p>10000||q<=0||Object.hasOwn(levels,p))throw Error('invalid_or_duplicate_level');levels[p]=q;}
     sides[side]=levels;
    }
    Object.assign(s,sides,{sid:event.sid,seq:event.seq,clock:m.clock,gapSeq:null,gapClock:null,gapReceivedAt:null,lastPayload:payload,receivedAt,ready:true,reason:null});return true;
   }
   if(!s.ready){if(s.sid!==null)rejectUpdate(s.reason);return false;}
   if(event.seq!==s.seq+1){s.gapSeq=event.seq;s.gapClock=m.clock;s.gapReceivedAt=receivedAt;return invalidate(s,'sequence_gap');}
   if(m.clock<s.clock||m.clock===s.clock&&s.snapshotClock===m.clock)return rejectUpdate('clock_regression');
   if(!['yes','no'].includes(m.side))throw Error('invalid_side');
   const p=fixed(m.price_dollars,4),delta=fixed(m.delta_fp,2,true),next=(s[m.side][p]??0)+delta;
   if(p<0||p>10000||!Number.isSafeInteger(next)||next<0)throw Error('negative_or_invalid_level');
   if(next===0)delete s[m.side][p];else s[m.side][p]=next;
   Object.assign(s,{seq:event.seq,clock:m.clock,lastPayload:payload,receivedAt});return true;
  }catch(e){return rejectUpdate(String(e));}
 }
 function snapshot(s,generation,event,at){const ok=apply(s,generation,event,at);if(ok&&event.type==='orderbook_snapshot')s.snapshotClock=event.msg.clock;return ok;}
 // A crossed complementary book is not executable evidence. Keep its sequence
 // state so a subsequent delta can uncross it; do not silently discard deltas.
 function usable(s,now,maxAge=30000){
  if(!s.ready||!Number.isSafeInteger(now)||!Number.isSafeInteger(maxAge)||maxAge<0||now<s.receivedAt||now-s.receivedAt>maxAge)return false;
  const yes=Object.keys(s.yes).map(Number),no=Object.keys(s.no).map(Number);
  return yes.length>0&&no.length>0&&Math.max(...yes)+Math.max(...no)<=10000;
 }
 // Invalid retry counters must not yield NaN (which timers can treat as zero).
 // Use the maximum local delay for malformed counters; honor longer server delays.
 const backoff=(attempt,retryAfterMs=0)=>{
  const local=Number.isSafeInteger(attempt)&&attempt>=0?Math.min(60000,1000*2**Math.min(10,attempt)):60000;
  return Math.max(local,Number.isFinite(retryAfterMs)?Math.max(0,Math.ceil(retryAfterMs)):0);
 };
 function test(){
  let n=0;const ok=x=>{if(!x)throw Error('book assertion '+(n+1));n++;};
  const s=init('T'),g=reconnect(s),ss=(seq,clock=10,yes=[['0.4000','10.00']],no=[['0.5900','9.00']])=>({type:'orderbook_snapshot',sid:2,seq,msg:{market_ticker:'T',clock,yes_dollars_fp:yes,no_dollars_fp:no}}),d=(seq,clock=11,delta='-2.50')=>({type:'orderbook_delta',sid:2,seq,msg:{market_ticker:'T',clock,side:'yes',price_dollars:'0.4000',delta_fp:delta}});
  ok(!snapshot(s,g,d(1,9),100));ok(snapshot(s,g,ss(2),101));ok(usable(s,102));ok(snapshot(s,g,d(3),103)&&s.yes[4000]===750);
  ok(!snapshot(s,g,d(3),104)&&s.yes[4000]===750);ok(snapshot(s,g,d(4,11,'-7.50'),105)&&!Object.hasOwn(s.yes,4000));
  ok(!snapshot(s,g,d(6,12),106)&&s.reason==='sequence_gap'&&!usable(s,106));ok(!snapshot(s,g,d(7,13),107));
  ok(snapshot(s,g,ss(8,14),108)&&s.yes[4000]===1000);ok(!usable(s,30109));ok(!snapshot(s,g,d(9,15,'-20.00'),109)&&!s.ready);
  const g2=reconnect(s);ok(!snapshot(s,g,ss(99),110));ok(snapshot(s,g2,ss(2,1),111));ok(snapshot(s,g2,ss(3,2,[],[]),112)&&!usable(s,112)&&Object.keys(s.yes).length===0);
  
  // Before the first usable snapshot, observed deltas and malformed snapshots
  // establish the same recovery floor as gaps on an established book.
  const gb=reconnect(s);
  ok(!snapshot(s,gb,d(5,15),115)&&s.sid===2&&s.gapSeq===5&&s.gapClock===15);
  ok(!snapshot(s,gb,ss(3,12),116)&&!usable(s,116));
  ok(!snapshot(s,gb,ss(5,15),117)&&!usable(s,117));
  ok(!snapshot(s,gb,{...ss(6,16),sid:3},118)&&!usable(s,118));
  ok(!snapshot(s,gb,ss(6,14),119)&&s.gapSeq===6&&s.gapClock===15);
  ok(snapshot(s,gb,ss(7,15),120)&&usable(s,120));
  const gb2=reconnect(s);
  ok(!snapshot(s,gb2,ss(5,15,null),121)&&s.gapSeq===5&&!usable(s,121));
  ok(!snapshot(s,gb2,ss(4,14),122)&&!usable(s,122));
  ok(snapshot(s,gb2,ss(6,16),123)&&usable(s,123));
  const gb3=reconnect(s);
  ok(snapshot(s,gb3,{...ss(1,1),sid:3},124)&&usable(s,124));

  // A delayed snapshot must not rewind the observed gap high-water mark.
  const gg=reconnect(s);ok(snapshot(s,gg,ss(1,10),120));
  ok(!snapshot(s,gg,d(5,14),121)&&s.gapSeq===5);
  ok(!snapshot(s,gg,ss(3,12),122)&&!usable(s,122));
  ok(!snapshot(s,gg,ss(5,14),123)&&!usable(s,123));
  ok(!snapshot(s,gg,d(7,16),124)&&s.gapSeq===7);
  ok(!snapshot(s,gg,ss(8,15),125)&&!usable(s,125));
  ok(!snapshot(s,gg,ss(8,16),126)&&s.gapSeq===8);
  ok(snapshot(s,gg,ss(9,16),126)&&usable(s,126)&&s.gapSeq===null);
  ok(!snapshot(s,gg,d(11,18),127)&&!usable(s,127));
  const gr=reconnect(s);ok(s.gapSeq===null&&s.gapClock===null&&snapshot(s,gr,ss(1,1),128)&&usable(s,128));
  
  // Recovery must also respect the latest observed local receive time.
  const gt=reconnect(s);ok(snapshot(s,gt,ss(1,10),100));
  ok(!snapshot(s,gt,d(5,15),200)&&s.gapReceivedAt===200);
  ok(!snapshot(s,gt,ss(6,16),150)&&!usable(s,200)&&s.gapSeq===6);
  ok(!snapshot(s,gt,d(7,17),300)&&s.gapReceivedAt===300);
  ok(!snapshot(s,gt,ss(8,18),250)&&!usable(s,300));
  ok(!snapshot(s,gt,ss(8,19),400)&&s.gapReceivedAt===400);
  ok(!snapshot(s,gt,ss(9,20),350)&&!usable(s,400));
  ok(snapshot(s,gt,ss(10,20),400)&&usable(s,400)&&s.gapReceivedAt===null);
  const gt2=reconnect(s);ok(s.gapReceivedAt===null);
  ok(!snapshot(s,gt2,d(1,10),500)&&s.gapReceivedAt===500);
  ok(!snapshot(s,gt2,ss(2,11),499)&&!usable(s,500));
  ok(snapshot(s,gt2,ss(3,12),501)&&usable(s,501));

  // A snapshot rejected during recovery must not hide a newer sequence or clock.
  const gh=reconnect(s);ok(snapshot(s,gh,ss(1,10),129));
  ok(!snapshot(s,gh,d(5,15),130)&&s.gapSeq===5);
  ok(!snapshot(s,gh,ss(9,14),131)&&s.gapSeq===9&&s.gapClock===15);
  ok(!snapshot(s,gh,ss(7,16),132)&&s.gapSeq===9&&s.gapClock===16);
  ok(!snapshot(s,gh,ss(10,15),133)&&s.gapSeq===10&&!usable(s,133));
  ok(!snapshot(s,gh,ss(10,17),134)&&s.gapClock===17);
  ok(snapshot(s,gh,ss(11,17),135)&&usable(s,135));

  // Invalid deltas and subsequent ignored deltas establish a recovery floor.
  const gi=reconnect(s);ok(snapshot(s,gi,ss(1,10),130));
  ok(!snapshot(s,gi,d(2,11,'-20.00'),131)&&s.gapSeq===2&&!usable(s,131));
  ok(!snapshot(s,gi,d(5,14),132)&&s.gapSeq===5);
  ok(!snapshot(s,gi,ss(3,12),133)&&!usable(s,133));
  ok(!snapshot(s,gi,ss(5,14),134)&&!usable(s,134));
  ok(snapshot(s,gi,ss(6,15),135)&&usable(s,135));
  ok(!snapshot(s,gi,d(7,14),136)&&s.gapSeq===7);
  ok(!snapshot(s,gi,ss(7,15),137)&&!usable(s,137));
  ok(snapshot(s,gi,ss(8,16),138)&&usable(s,138));
  // Conflicting duplicate invalidates; a later ignored delta sets the floor.
  ok(!snapshot(s,gi,ss(8,16,[['0.4000','11.00']]),139)&&!usable(s,139));
  ok(!snapshot(s,gi,d(10,18),140)&&s.gapSeq===10);
  ok(!snapshot(s,gi,ss(9,17),141)&&!usable(s,141));
  ok(snapshot(s,gi,ss(11,19),142)&&usable(s,142));

  // A malformed higher-sequence snapshot is itself evidence of a newer update.
  const gs=reconnect(s);ok(snapshot(s,gs,ss(1,10),150));
  ok(!snapshot(s,gs,ss(5,14,null),151)&&s.gapSeq===5&&!usable(s,151));
  ok(!snapshot(s,gs,ss(3,12),152)&&!usable(s,152));
  ok(!snapshot(s,gs,ss(5,14),153)&&!usable(s,153));
  ok(snapshot(s,gs,ss(6,15),154)&&usable(s,154));
  ok(!snapshot(s,gs,ss(9,14),155)&&s.gapSeq===9&&!usable(s,155));
  ok(!snapshot(s,gs,ss(8,16),156)&&!usable(s,156));
  ok(snapshot(s,gs,ss(10,16),157)&&usable(s,157));

  // A newer sequence must never make an older snapshot usable.
  const g3=reconnect(s);ok(s.snapshotClock===null);
  ok(snapshot(s,g3,ss(1,20),200));
  ok(!snapshot(s,g3,ss(2,19),201)&&s.reason==='clock_regression'&&!usable(s,201));
  ok(snapshot(s,g3,ss(3,21),202)&&usable(s,202));
  ok(!snapshot(s,g3,d(4,22),201)&&s.reason==='receive_time_regression'&&!usable(s,202));
  ok(snapshot(s,g3,ss(5,22),203)&&usable(s,203));
  ok(!snapshot(s,g3,ss(4,19),200)&&usable(s,203));
  const g4=reconnect(s);ok(s.snapshotClock===null&&snapshot(s,g4,ss(1,1),204)&&usable(s,204));
  // Exact duplicates are harmless; contradictory same-sequence messages require a fresh snapshot.
  const g5=reconnect(s);ok(snapshot(s,g5,ss(1,10),300));
  const reordered=ss(1,10);reordered.msg={clock:10,no_dollars_fp:reordered.msg.no_dollars_fp,yes_dollars_fp:reordered.msg.yes_dollars_fp,market_ticker:'T'};
  ok(!snapshot(s,g5,reordered,301)&&usable(s,301));
  ok(!snapshot(s,g5,ss(1,10,[['0.4000','11.00']]),302)&&s.reason==='conflicting_duplicate'&&!usable(s,302));
  ok(!snapshot(s,g5,d(2),303));ok(snapshot(s,g5,ss(3,12),304)&&usable(s,304));
  ok(snapshot(s,g5,d(4,13),305));ok(!snapshot(s,g5,d(4,13,'-1.00'),306)&&s.reason==='conflicting_duplicate'&&!usable(s,306));
  const g6unknown=reconnect(s);ok(s.lastPayload===null);ok(!snapshot(s,g6unknown,ss(-1,10),307)&&!usable(s,307)&&s.reconnectRequired);
  const g6=reconnect(s);
  ok(!snapshot(s,g6,ss(1,-1),308)&&!usable(s,308));ok(!snapshot(s,g6,{...ss(1),sid:-1},309)&&!usable(s,309));
  ok(!snapshot(s,g6,ss(1),310)&&!usable(s,310));
  ok(snapshot(s,g6,ss(2),311)&&usable(s,311));
  // Same-sequence conflicting payloads may carry a higher observed clock.
  const gd=reconnect(s);ok(snapshot(s,gd,ss(1,10),320));
  ok(!snapshot(s,gd,ss(1,20),321)&&s.gapSeq===1&&s.gapClock===20&&!usable(s,321));
  ok(!snapshot(s,gd,ss(2,15),322)&&s.gapSeq===2&&s.gapClock===20&&!usable(s,322));
  ok(snapshot(s,gd,ss(3,20),323)&&usable(s,323));
  // Same-sequence lower-clock conflicts must not lower the accepted floor.
  ok(!snapshot(s,gd,ss(3,19),324)&&s.gapClock===20);
  ok(!snapshot(s,gd,ss(4,19),325)&&!usable(s,325));
  ok(snapshot(s,gd,ss(5,21),326)&&usable(s,326));
  // An invalid exchange clock on a known subscription still exposes a sequence.
  const gm=reconnect(s);ok(snapshot(s,gm,ss(1,10),330));
  ok(!snapshot(s,gm,ss(5,null),335)&&s.gapSeq===5&&s.gapClock===10&&!usable(s,335));
  ok(!snapshot(s,gm,ss(3,12),336)&&!usable(s,336));
  ok(!snapshot(s,gm,d(7,-1),337)&&s.gapSeq===7&&s.gapReceivedAt===337);
  ok(!snapshot(s,gm,ss(7,14),338)&&!usable(s,338));
  ok(snapshot(s,gm,ss(8,15),339)&&usable(s,339));
  const gm2=reconnect(s);ok(snapshot(s,gm2,ss(1,1),340)&&usable(s,340));
  // A malformed exchange clock before the first snapshot still preserves identity, sequence and valid receipt time.
  const ga=reconnect(s);
  ok(!snapshot(s,ga,d(8,null),341)&&s.sid===2&&s.gapSeq===8&&s.gapReceivedAt===341);
  ok(!snapshot(s,ga,ss(3,12),342)&&!usable(s,342));
  ok(!snapshot(s,ga,{...ss(9,13),sid:3},343)&&!usable(s,343));
  ok(!snapshot(s,ga,ss(8,14),344)&&!usable(s,344));
  ok(!snapshot(s,ga,ss(9,15),340)&&!usable(s,344));
  ok(snapshot(s,ga,ss(10,15),345)&&usable(s,345));
  const ga2=reconnect(s);
  ok(!snapshot(s,ga2,ss(5,-1),346)&&s.sid===2&&s.gapSeq===5);
  ok(!snapshot(s,ga2,ss(4,12),347)&&!usable(s,347));
  ok(snapshot(s,ga2,ss(6,13),348)&&usable(s,348));
  const ga3=reconnect(s);
  ok(!snapshot(s,ga3,{...ss(9,null),sid:-1},349)&&s.sid===null&&s.gapSeq===null);
  ok(snapshot(s,ga3,ss(1,1),350)&&usable(s,350));
  // Malformed local receipt times cannot hide newer sequence or clock evidence.
  const gx=reconnect(s);ok(snapshot(s,gx,ss(1,10),350));
  ok(!snapshot(s,gx,ss(5,15),NaN)&&s.gapSeq===5&&s.gapClock===15&&!usable(s,350));
  ok(!snapshot(s,gx,ss(3,12),351)&&!usable(s,351));
  ok(!snapshot(s,gx,d(7,18),-1)&&s.gapSeq===7&&s.gapClock===18);
  ok(!snapshot(s,gx,ss(8,17),352)&&!usable(s,352));
  ok(snapshot(s,gx,ss(9,18),353)&&usable(s,353));
  ok(!snapshot(s,gx,d(11,null),Infinity)&&s.gapSeq===11&&s.gapClock===18);
  ok(!snapshot(s,gx,ss(10,19),354)&&!usable(s,354));
  ok(snapshot(s,gx,ss(12,19),355)&&usable(s,355));
  // A first message with invalid receipt time must still bind valid identity
  // and sequence evidence; only a newer full snapshot can restore usability.
  const gp=reconnect(s);
  ok(!snapshot(s,gp,ss(5,15),NaN)&&s.sid===2&&s.gapSeq===5&&s.gapClock===15&&s.gapReceivedAt===null);
  ok(!snapshot(s,gp,ss(3,12),356)&&!usable(s,356));
  ok(!snapshot(s,gp,{...ss(6,16),sid:3},357)&&!usable(s,357));
  ok(!snapshot(s,gp,ss(5,15),358)&&!usable(s,358));
  ok(snapshot(s,gp,ss(6,16),359)&&usable(s,359));
  const gp2=reconnect(s);
  ok(!snapshot(s,gp2,d(7,18),-1)&&s.sid===2&&s.gapSeq===7&&s.gapReceivedAt===null);
  ok(!snapshot(s,gp2,ss(6,19),360)&&!usable(s,360));
  ok(snapshot(s,gp2,ss(8,19),361)&&usable(s,361));
  const gp3=reconnect(s);
  ok(!snapshot(s,gp3,{...ss(9,20),sid:-1},NaN)&&s.sid===null&&s.gapSeq===null);
  ok(snapshot(s,gp3,ss(1,1),362)&&usable(s,362));
  // An unknown sequence on an identified subscription needs a fresh generation.
  const gu=reconnect(s);ok(snapshot(s,gu,ss(1,10),370));
  ok(!snapshot(s,gu,ss(null,50),371)&&s.reconnectRequired&&!usable(s,371));
  ok(!snapshot(s,gu,ss(2,11),372)&&!usable(s,372));
  ok(!snapshot(s,gu,ss(99,99),373)&&!usable(s,373));
  const gu2=reconnect(s);ok(!s.reconnectRequired&&!snapshot(s,gu,ss(100,100),374));
  ok(snapshot(s,gu2,ss(1,1),375)&&usable(s,375));
  const gu3=reconnect(s);ok(!snapshot(s,gu3,d(5,15),376)&&s.sid===2);
  ok(!snapshot(s,gu3,d(-1,16),NaN)&&s.reconnectRequired);
  ok(!snapshot(s,gu3,ss(6,17),377)&&!usable(s,377));
  const gu4=reconnect(s);ok(snapshot(s,gu4,ss(1,1),378)&&usable(s,378));
  // Unknown sequence on the first identified message requires a reconnect too.
  const guf=reconnect(s);
  ok(!snapshot(s,guf,ss(null,50),380)&&s.sid===2&&s.reconnectRequired&&!usable(s,380));
  ok(!snapshot(s,guf,ss(1,10),381)&&!usable(s,381));
  ok(!snapshot(s,guf,ss(99,99),382)&&!usable(s,382));
  const guf2=reconnect(s);
  ok(!snapshot(s,guf2,d(-1,50),NaN)&&s.sid===2&&s.reconnectRequired);
  ok(!snapshot(s,guf2,ss(1,10),383)&&!usable(s,383));
  const guf3=reconnect(s);
  ok(!snapshot(s,guf2,ss(100,100),384)&&!s.reconnectRequired);
  ok(snapshot(s,guf3,ss(1,1),385)&&usable(s,385));
  // An invalid subscription identity cannot bind the generation.
  const guf4=reconnect(s);
  ok(!snapshot(s,guf4,{...ss(null),sid:-1},386)&&s.sid===null&&!s.reconnectRequired);
  ok(snapshot(s,guf4,ss(1,1),387)&&usable(s,387));
  // No transport generation has been opened until reconnect() is called.
  const fresh=init('T');
  ok(!snapshot(fresh,0,ss(1,10),390)&&!usable(fresh,390)&&fresh.sid===null);
  ok(!snapshot(fresh,0,d(2,11),391)&&fresh.gapSeq===null);
  ok(!snapshot(fresh,0,ss(null),392)&&!fresh.reconnectRequired);
  const firstGeneration=reconnect(fresh);
  ok(firstGeneration===1&&!snapshot(fresh,0,ss(99,99),393));
  ok(snapshot(fresh,firstGeneration,ss(1,1),394)&&usable(fresh,394));
  // Complementary best bids may lock, but must not cross for usable evidence.
  const g7=reconnect(s);
  ok(snapshot(s,g7,ss(1,10,[['0.4100','10.00']],[['0.6000','9.00']]),400)&&!usable(s,400)&&s.ready);
  const uncross={...d(2,11,'-10.00'),msg:{...d(2,11,'-10.00').msg,price_dollars:'0.4100'}};
  ok(snapshot(s,g7,uncross,401)&&!usable(s,401)&&s.seq===2);
  const lock={...d(3,12,'10.00'),msg:{...d(3,12,'10.00').msg,price_dollars:'0.4000'}};
  ok(snapshot(s,g7,lock,402)&&usable(s,402));
  const cross={...d(4,13,'1.00'),msg:{...d(4,13,'1.00').msg,price_dollars:'0.4100'}};
  ok(snapshot(s,g7,cross,403)&&!usable(s,403)&&s.seq===4);
  const remove={...cross,seq:5,msg:{...cross.msg,clock:14,delta_fp:'-1.00'}};
  ok(snapshot(s,g7,remove,404)&&usable(s,404));
  ok(!usable(s,404,Infinity)&&!usable(s,404,-1)&&!usable(s,404,0.5));
  ok(usable(s,404,0)&&!usable(s,405,0));
  ok(backoff(0)===1000&&backoff(3)===8000&&backoff(10)===60000&&backoff(2,90000)===90000);
  for(const invalid of [NaN,Infinity,-1,0.5,undefined,null,'2'])ok(backoff(invalid)===60000);
  ok(backoff(NaN,90000)===90000);
  ok(backoff(0,1500.1)===1501);
  ok(backoff(0,NaN)===1000);
  ok(backoff(Number.MAX_SAFE_INTEGER)===60000);
  return n;
 }
 return {init,reconnect,apply:snapshot,usable,backoff,test};
}
const {init,reconnect,apply,usable,backoff,test}=bookIntegrityModule();
export {init,reconnect,apply,usable,backoff};
if(process.argv.includes('--test'))console.log(JSON.stringify({bookIntegrityAssertionsPassed:test()}));
