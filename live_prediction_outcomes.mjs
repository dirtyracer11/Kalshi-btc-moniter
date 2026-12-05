function scorePredictions(observations){
 let evaluated=0,correct=0,marketCorrect=0,brier=0,marketBrier=0;
 const paired={bothCorrect:0,modelOnly:0,marketOnly:0,neitherCorrect:0};
 for(const o of Object.values(observations)){if(!["yes","no"].includes(o.predictionOutcome)||![o.p,o.marketProbability].every(p=>Number.isFinite(p)&&p>=0&&p<=1))continue;const y=Number(o.predictionOutcome==="yes");evaluated++;const m=(o.p>=.5)===Boolean(y),k=(o.marketProbability>=.5)===Boolean(y);correct+=Number(m);marketCorrect+=Number(k);paired[m?k?"bothCorrect":"modelOnly":k?"marketOnly":"neitherCorrect"]++;brier+=(o.p-y)**2;marketBrier+=(o.marketProbability-y)**2;}
 return {evaluated,correct,marketCorrect,paired,brier:evaluated?brier/evaluated:null,marketBrier:evaluated?marketBrier/evaluated:null};
}
function applyPublicSettlement(o,m,at){
 if(!["settled","finalized"].includes(m.status)||!["yes","no"].includes(m.result)||m.is_provisional===true)return false;
 o.predictionOutcome=m.result;o.predictionSettledAt=at;
 if(o.state==="pending"){o.state="settled";o.win=m.result===o.side;o.netCents=(o.win?100:0)-o.costCents-o.feeCents;o.settledAt=at;}
 return true;
}
function selftest(){let n=0;const ok=v=>{if(!v)throw Error("test "+(n+1));n++;};const a={p:.8,marketProbability:.6,state:"no_signal"},b={p:.3,marketProbability:.4,state:"pending",side:"no",costCents:50,feeCents:2};ok(!applyPublicSettlement(a,{status:"finalized",result:"yes",is_provisional:true},1));ok(applyPublicSettlement(a,{status:"finalized",result:"yes"},2));ok(a.state==="no_signal"&&a.netCents===undefined);ok(applyPublicSettlement(b,{status:"settled",result:"no"},3));ok(b.state==="settled"&&b.win&&b.netCents===48);const s=scorePredictions({a,b,c:{p:.9,state:"no_signal"}});ok(s.evaluated===2&&s.correct===2&&s.marketCorrect===2);ok(Math.abs(s.brier-.065)<1e-9);ok(Math.abs(s.marketBrier-.16)<1e-9);ok(scorePredictions({}).brier===null);ok(s.paired.bothCorrect===2);const split=scorePredictions([{p:.8,marketProbability:.2,predictionOutcome:'yes'},{p:.8,marketProbability:.2,predictionOutcome:'no'}]);ok(split.paired.modelOnly===1&&split.paired.marketOnly===1);return n;}
export {scorePredictions,applyPublicSettlement};
if(process.argv.includes('--test'))console.log(JSON.stringify({liveOutcomeAssertionsPassed:selftest()}));
