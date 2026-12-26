import {same} from './bridge.js';
const CACHE='hearthglance-private-data-v1';
const LEGACY='hearthglance-web-v1';
export function onlyUpdatedChanged(prev,next){
 if(!prev||!next)return false;
 if(prev.snapshot&&next.snapshot){
  if(!same(prev.config,next.config))return false;
  return onlyUpdatedChanged(prev.snapshot,next.snapshot);
 }
 const keys=new Set([...Object.keys(prev),...Object.keys(next)]);
 for(const k of keys){if(k!=='updated'&&!same(prev[k],next[k]))return false;}
 return true;
}
// The saved record contains dashboard data only, never an HA token or CSRF token.
export class OfflineStore {
 constructor(storage=globalThis.caches,legacy=globalThis.localStorage,base=globalThis.location?.href){
  this.storage=storage;this.legacy=legacy;this.key=new URL('./offline-snapshot',base).href;
  this.epoch=0;this.pending=Promise.resolve();
 }
 async read(){
  try{const response=await (await this.storage.open(CACHE)).match(this.key);if(response)return response.json();}catch{}
  try{return JSON.parse(this.legacy.getItem(LEGACY));}catch{return null;}
 }
 write(record){
  const epoch=this.epoch,body=JSON.stringify(record);
  this.pending=this.pending.catch(()=>false).then(async()=>{
   if(epoch!==this.epoch)return false;
   try{
    const cache=await this.storage.open(CACHE);
    await cache.put(this.key,new Response(body,{headers:{'Content-Type':'application/json'}}));
    try{this.legacy.removeItem(LEGACY);}catch{}
    return true;
   }catch{
    try{this.legacy.setItem(LEGACY,body);return true;}catch{return false;}
   }
  });
  return this.pending;
 }
 async clear(){
  this.epoch++;
  await this.pending.catch(()=>{});
  try{await this.storage.delete(CACHE);}catch{}
  try{this.legacy.removeItem(LEGACY);}catch{}
 }
}
// Defers snapshot serialization/writes to idle time, coalesces to the newest record, throttles updated-only writes,
// and cancels across sign-out or account epoch changes.
export class OfflineSaver {
 constructor({
  store,onResult=()=>{},minInterval=10*60*1000,idleTimeout=5000,fallbackDelay=1500,now=()=>Date.now(),
  requestIdle=typeof globalThis.requestIdleCallback==='function'?(fn,opts)=>globalThis.requestIdleCallback(fn,opts):null,
  cancelIdle=typeof globalThis.cancelIdleCallback==='function'?id=>globalThis.cancelIdleCallback(id):null,
  setTimer=(fn,ms)=>setTimeout(fn,ms),clearTimer=id=>clearTimeout(id),
 }={}){
  Object.assign(this,{store,onResult,minInterval,idleTimeout,fallbackDelay,now,requestIdle,cancelIdle,setTimer,clearTimer});
  this.epoch=0;this.queued=null;this.handle=null;this.usingIdle=false;
  this.lastSaved=null;this.lastSavedAt=-Infinity;this.writing=false;this.flushAfter=false;this._inFlight=null;
 }
 seed(record,savedAt=this.now()){this.lastSaved=record;this.lastSavedAt=Number.isFinite(savedAt)?savedAt:-Infinity;}
 schedule(record){
  if(!this.queued&&this.lastSaved&&onlyUpdatedChanged(this.lastSaved,record)&&this.now()-this.lastSavedAt<this.minInterval)return false;
  this.queued={record,epoch:this.epoch};
  if(!this.writing&&this.handle===null)this._arm();
  return true;
 }
 _arm(){
  if(this.handle!==null)return;
  const epoch=this.epoch;
  const run=()=>{this.handle=null;this.usingIdle=false;if(epoch===this.epoch)this.flush();};
  if(this.requestIdle){this.usingIdle=true;this.handle=this.requestIdle(run,{timeout:this.idleTimeout});}
  else{this.usingIdle=false;this.handle=this.setTimer(run,this.fallbackDelay);}
 }
 _clearHandle(){
  if(this.handle===null)return;
  const handle=this.handle,idle=this.usingIdle;
  this.handle=null;this.usingIdle=false;
  if(idle)this.cancelIdle?.(handle);else this.clearTimer(handle);
 }
 flush(){
  this._clearHandle();
  if(this.writing){this.flushAfter=true;const inFlight=this._inFlight;return inFlight.then(()=>this.queued?this.flush():this._inFlight);}
  if(!this.queued)return Promise.resolve(null);
  const {record,epoch}=this.queued;this.queued=null;this.flushAfter=false;
  if(epoch!==this.epoch)return Promise.resolve(false);
  this.writing=true;
  let write;
  try{write=Promise.resolve(this.store.write(record));}catch{write=Promise.resolve(false);}
  const done=ok=>{
   this.writing=false;
   if(this._inFlight===run)this._inFlight=null;
   if(epoch!==this.epoch){this.flushAfter=false;return false;}
   if(ok){this.lastSaved=record;this.lastSavedAt=this.now();}
   this.onResult(ok);
   if(this.queued&&this.queued.epoch===this.epoch){
    if(this.flushAfter){this.flushAfter=false;this.flush();}
    else if(this.handle===null)this._arm();
   }else this.flushAfter=false;
   return ok;
  };
  const run=write.then(ok=>done(Boolean(ok)),()=>done(false));
  this._inFlight=run;
  return run;
 }
 cancel(){
  this.epoch++;this.queued=null;this.lastSaved=null;this.lastSavedAt=-Infinity;this.flushAfter=false;
  this._clearHandle();
 }
}
