// Storage compatibility marker, not a policy approval.
export const SIMPLE_ROUTINE_CONTROL="SIMPLE_ROUTINE_POC";
export const SIMPLE_CONTROL_EXPIRY="9999-12-31T00:00:00.000Z";
export function simpleAutomatic(c){
 return c?.Mode==="AUTONOMOUS"&&c.ApprovalReference===SIMPLE_ROUTINE_CONTROL&&c.RoutingEnabled===true&&c.InternalDispatchEnabled===true&&c.ExternalDispatchEnabled===false&&c.HybridDispatchEnabled===false&&c.CompletionEnabled===false&&c.TestExecution==null&&c.active===true&&["ADMIN","MAINTENANCE_SUPERVISOR"].includes(c.role);
}
export function visibleMode(c){
 return c?.Mode==="AUTONOMOUS"&&c.ApprovalReference===SIMPLE_ROUTINE_CONTROL&&c.RoutingEnabled===true&&c.InternalDispatchEnabled===true?"AUTOMATIC":"MANUAL";
}
