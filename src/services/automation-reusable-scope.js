// Exact reviewed variants only; no fuzzy text or model-controlled authorization.
export function validateVariants(input){
 if(input==null)return [];
 if(!Array.isArray(input)||input.length>20)throw Error("At most 20 explicitly approved scope variants.");
 const seen=new Set();
 return input.map(v=>{
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="requiredCapability,requiredService,scopeOfWork")throw Error("Each variant requires an exact service, capability and scope.");
  const result={};
  for(const [k,max] of [["requiredService",1000],["requiredCapability",1000],["scopeOfWork",10000]]){
   if(typeof v[k]!=="string"||!v[k].trim()||v[k].length>max||v[k]!==v[k].trim())throw Error("Invalid exact variant text.");
   result[k]=v[k];
  }
  const key=JSON.stringify(result);if(seen.has(key))throw Error("Duplicate scope variant.");seen.add(key);return result;
 });
}

export function exactVariant(cap,request){
 return Array.isArray(cap?.ScopeVariants)&&cap.ScopeVariants.some(v=>v.requiredService===request.requiredService&&v.requiredCapability===request.requiredCapability&&v.scopeOfWork===request.scopeOfWork);
}

export function selectCapability(rows,request){
 const matches=rows.filter(p=>p.RequiredService===request.requiredService&&p.RequiredCapability===request.requiredCapability||exactVariant(p,request));
 return matches.length===1?matches[0]:null;
}

export function scopeApproved(cap,request){
 return !!cap&&((cap.RequiredService===request.requiredService&&cap.RequiredCapability===request.requiredCapability&&typeof cap.ExactScopeOfWork==="string"&&cap.ExactScopeOfWork===request.scopeOfWork)||exactVariant(cap,request));
}
