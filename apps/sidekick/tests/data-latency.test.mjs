import test from 'node:test';
import assert from 'node:assert/strict';
import {Bridge,message} from '../bridge.js';
import {OfflineSaver,onlyUpdatedChanged} from '../offline-store.js';

const tick=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});return {promise,resolve,reject};};

const makeSnapshot=(extra={})=>({
 start:'2026-11-01T00:00:00Z',end:'2026-12-13T00:00:00Z',
 states:{
  'weather.home':{state:'sunny',attributes:{temperature:70}},
  'sensor.solar':{state:'4.2',attributes:{unit_of_measurement:'kWh'}},
 },
 calendars:{'calendar.home':[{summary:'Dinner',start:'2026-11-08',end:'2026-11-09'}]},
 todos:{'todo.home':[{uid:'1',summary:'Dishes',status:'needs_action'}],'todo.other':[{uid:'2',summary:'Milk',status:'needs_action'}]},
 recipes:[{id:'r1',title:'Soup',ingredients:'Water'}],
 forecast:[{datetime:'2026-11-08T12:00:00Z',temperature:70}],
 hashes:{states:'s1',calendars:'c1',todos:'t1',recipes:'r1',forecast:'f1'},
 errors:[],updated:'2026-11-08T12:00:00Z',...extra,
});

test('delta refresh skips unchanged sections and preserves state identity without stringifying data',async()=>{
 const initial=makeSnapshot();
 const deltas=[
  // Only todos in delta (todo.home changed, todo.other identical); states/recipes/calendars/forecast omitted.
  {
   updated:'2026-11-08T12:01:00Z',
   hashes:{states:'s1',calendars:'c1',todos:'t2',recipes:'r1',forecast:'f1'},
   todos:{
    'todo.home':[{uid:'1',summary:'Dishes',status:'completed'}],
    'todo.other':[{uid:'2',summary:'Milk',status:'needs_action'}],
   },
  },
  // States in delta: weather.home equal (identity must stay), sensor.solar changed.
  {
   updated:'2026-11-08T12:02:00Z',
   hashes:{states:'s2',calendars:'c1',todos:'t2',recipes:'r1',forecast:'f1'},
   states:{
    'weather.home':{state:'sunny',attributes:{temperature:70}},
    'sensor.solar':{state:'5.5',attributes:{unit_of_measurement:'kWh'}},
   },
  },
 ];
 const b=new Bridge({snapshot:initial,request:async()=>deltas.shift(),save(){},updated(){},status(){},csrf:'csrf'});
 const counts={recipes:0,todoHome:0,todoOther:0,forecast:0,calendar:0};
 const stringified=[];
 const originalStringify=JSON.stringify;
 JSON.stringify=(value,...rest)=>{stringified.push(value);return originalStringify(value,...rest);};
 try{
  await b.subscribe(()=>counts.recipes++,{type:'hearthglance_recipes/subscribe'});
  await b.subscribe(()=>counts.todoHome++,{type:'todo/item/subscribe',entity_id:'todo.home'});
  await b.subscribe(()=>counts.todoOther++,{type:'todo/item/subscribe',entity_id:'todo.other'});
  await b.subscribe(()=>counts.forecast++,{type:'weather/subscribe_forecast'});
  await b.subscribe(()=>counts.calendar++,{type:'calendar/event/subscribe',entity_id:'calendar.home',start:'2026-11-07T00:00:00Z',end:'2026-11-10T00:00:00Z'});
  assert.deepEqual(counts,{recipes:1,todoHome:1,todoOther:1,forecast:1,calendar:1});
  assert.equal(stringified.length,0,'first deliveries on subscribe do not JSON.stringify');

  const weatherBefore=b.states['weather.home'];
  const solarBefore=b.states['sensor.solar'];
  await b.refresh();
  assert.deepEqual(counts,{recipes:1,todoHome:2,todoOther:1,forecast:1,calendar:1});
  assert.equal(b.states['weather.home'],weatherBefore);
  assert.equal(b.states['sensor.solar'],solarBefore);
  assert.deepEqual(stringified,[initial.hashes],'only known hashes were stringified');

  stringified.length=0;
  await b.refresh();
  assert.deepEqual(counts,{recipes:1,todoHome:2,todoOther:1,forecast:1,calendar:1});
  assert.equal(b.states['weather.home'],weatherBefore);
  assert.equal(b.states['sensor.solar'].state,'5.5');
  assert.equal(stringified.length,1,'states comparison does not JSON.stringify');
 }finally{JSON.stringify=originalStringify;}
});

test('calendar subscriptions deliver when their range changes or on first delivery after range refresh',async()=>{
 const initial=makeSnapshot();
 const b=new Bridge({
  snapshot:initial,
  request:async()=>({
   start:'2026-12-01T00:00:00Z',end:'2027-01-12T00:00:00Z',
   calendars:{'calendar.home':[{summary:'Holiday',start:'2026-12-25',end:'2026-12-26'}]},
   updated:'2026-12-01T12:00:00Z',
  }),
  save(){},updated(){},status(){},csrf:'csrf',
 });
 const delivered=[];
 await b.subscribe(data=>delivered.push(data.events.map(e=>e.summary)),{
  type:'calendar/event/subscribe',entity_id:'calendar.home',start:'2026-12-24T00:00:00Z',end:'2026-12-27T00:00:00Z',
 });
 assert.deepEqual(delivered,[['Holiday']]);
});

test('calendar date parsing is cached per event in a WeakMap without mutating delivered objects',async()=>{
 let reads=0;
 const allDay={summary:'Dinner'};
 Object.defineProperty(allDay,'start',{enumerable:true,get(){reads++;return '2026-11-08';}});
 Object.defineProperty(allDay,'end',{enumerable:true,get(){reads++;return '2026-11-09';}});
 const timed={summary:'Call'};
 Object.defineProperty(timed,'start',{enumerable:true,get(){reads++;return {dateTime:'2026-11-08T14:00:00Z'};}});
 Object.defineProperty(timed,'end',{enumerable:true,get(){reads++;return {dateTime:'2026-11-08T15:00:00Z'};}});
 const snap=makeSnapshot({calendars:{'calendar.home':[allDay,timed]}});
 const keysBefore=Object.keys(allDay);

 const first=message(snap,{type:'calendar/event/subscribe',entity_id:'calendar.home',start:'2026-11-07T00:00:00Z',end:'2026-11-10T00:00:00Z'});
 assert.equal(first.events.length,2);
 assert.equal(first.events[0],allDay);
 assert.equal(first.events[1],timed);
 assert.deepEqual(Object.keys(allDay),keysBefore);
 assert.equal(reads,4);

 // Repeated navigations reuse cached start/end bounds without re-reading or re-parsing.
 const second=message(snap,{type:'calendar/event/subscribe',entity_id:'calendar.home',start:'2026-11-08T13:30:00Z',end:'2026-11-08T14:30:00Z'});
 assert.ok(second.events.includes(timed));
 const localNoon=message(snap,{type:'calendar/event/subscribe',entity_id:'calendar.home',start:new Date(2026,10,8,12,0).toISOString(),end:new Date(2026,10,8,13,0).toISOString()});
 assert.ok(localNoon.events.includes(allDay));
 const outside=message(snap,{type:'calendar/event/subscribe',entity_id:'calendar.home',start:'2026-11-12T00:00:00Z',end:'2026-11-15T00:00:00Z'});
 assert.equal(outside.events.length,0);
 assert.equal(reads,4);
});

test('write waits for an older pending poll and always runs a fresh post-write refresh before resolving',async()=>{
 const pollGate=deferred(),postWriteGate=deferred();
 const calls=[];
 const b=new Bridge({
  snapshot:makeSnapshot(),
  request:(path,options)=>{
   calls.push({path,method:options?.method||'GET'});
   if(options?.method==='POST')return Promise.resolve({ok:true});
   if(calls.filter(c=>c.method==='GET').length===1)return pollGate.promise;
   return postWriteGate.promise;
  },
  save(){},updated(){},status(){},csrf:'csrf',
 });
 const seen=[];
 await b.subscribe(data=>seen.push(data.items[0].status),{type:'todo/item/subscribe',entity_id:'todo.home'});

 const poll=b.refresh();
 assert.equal(calls.length,1);

 let writeResolved=false;
 const writing=b.callService('todo','update_item',{item:'1',status:'completed'},{entity_id:'todo.home'}).then(res=>{writeResolved=true;return res;});
 await tick();
 assert.equal(calls.filter(c=>c.method==='POST').length,1);
 assert.equal(writeResolved,false);

 // Older poll resolves with pre-write data: write must NOT resolve yet and must trigger a post-write refresh.
 pollGate.resolve({updated:'2026-11-08T12:01:00Z',todos:{'todo.home':[{uid:'1',summary:'Dishes',status:'needs_action'}]}});
 await poll;await tick();
 assert.equal(writeResolved,false);
 const gets=calls.filter(c=>c.method==='GET');
 assert.equal(gets.length,2);
 assert.match(gets[1].path,/refresh=1/);

 postWriteGate.resolve({updated:'2026-11-08T12:02:00Z',todos:{'todo.home':[{uid:'1',summary:'Dishes',status:'completed'}]}});
 const result=await writing;
 assert.deepEqual(result,{ok:true});
 assert.equal(b.snapshot.todos['todo.home'][0].status,'completed');
 assert.deepEqual(seen,['needs_action','completed']);
});

test('write propagates 401 from post-write refresh and never retries confirmed writes on offline failure',async()=>{
 let posts=0;
 const unauthorized=new Bridge({
  snapshot:makeSnapshot(),
  request:async(path,options)=>{
   if(options?.method==='POST'){posts++;return {saved:true};}
   const err=new Error('Unauthorized');err.status=401;throw err;
  },
  save(){},updated(){},status(){},csrf:'csrf',
 });
 await assert.rejects(unauthorized.callWS({type:'todo/update'}),err=>err.status===401);
 assert.equal(posts,1);

 let offlinePosts=0;
 const offline=new Bridge({
  snapshot:makeSnapshot(),
  request:async(path,options)=>{
   if(options?.method==='POST'){offlinePosts++;return {saved:true};}
   throw new Error('Network down');
  },
  save(){},updated(){},status(){},csrf:'csrf',
 });
 assert.deepEqual(await offline.callWS({type:'todo/update'}),{saved:true});
 assert.equal(offlinePosts,1);
 assert.equal(offline.connected,false);
 await assert.rejects(offline.callWS({type:'todo/update'}),/offline/);
 assert.equal(offlinePosts,1);
});

function fakeTimers(){
 let nextId=0;
 const idle=new Map(),timers=new Map();
 return {
  idle,timers,
  requestIdle:(fn,opts)=>{const id=++nextId;idle.set(id,{fn,opts});return id;},
  cancelIdle:id=>idle.delete(id),
  setTimer:(fn,ms)=>{const id=++nextId;timers.set(id,{fn,ms});return id;},
  clearTimer:id=>timers.delete(id),
  runIdle(){for(const [id,entry] of [...idle]){idle.delete(id);entry.fn();}},
  runTimers(){for(const [id,entry] of [...timers]){timers.delete(id);entry.fn();}},
 };
}

test('OfflineSaver defers writes to idle time, coalesces to newest, and falls back to timeout',async()=>{
 const t=fakeTimers();
 const written=[],results=[];
 const saver=new OfflineSaver({
  store:{write:async record=>{written.push(record);return true;}},
  onResult:ok=>results.push(ok),
  requestIdle:t.requestIdle,cancelIdle:t.cancelIdle,setTimer:t.setTimer,clearTimer:t.clearTimer,
 });
 const s1=makeSnapshot({updated:'2026-11-08T12:00:00Z'});
 const s2={...s1,updated:'2026-11-08T12:01:00Z',todos:{...s1.todos,'todo.home':[{uid:'1',summary:'A'}]}};
 const s3={...s1,updated:'2026-11-08T12:02:00Z',todos:{...s1.todos,'todo.home':[{uid:'1',summary:'B'}]}};
 saver.schedule({config:{},snapshot:s1});
 saver.schedule({config:{},snapshot:s2});
 saver.schedule({config:{},snapshot:s3});
 assert.equal(written.length,0);
 assert.equal(t.idle.size,1);
 t.runIdle();await tick();
 assert.equal(written.length,1);
 assert.equal(written[0].snapshot,s3);
 assert.deepEqual(results,[true]);

 // Fallback to setTimer when requestIdleCallback is unavailable.
 const t2=fakeTimers(),written2=[];
 const fallback=new OfflineSaver({
  store:{write:async record=>{written2.push(record);return true;}},
  requestIdle:null,cancelIdle:null,setTimer:t2.setTimer,clearTimer:t2.clearTimer,fallbackDelay:1200,
 });
 fallback.schedule({config:{},snapshot:s1});
 assert.equal(written2.length,0);
 assert.equal(t2.timers.size,1);
 assert.equal([...t2.timers.values()][0].ms,1200);
 t2.runTimers();await tick();
 assert.equal(written2.length,1);
});

test('OfflineSaver throttles updated-only snapshots to 10 minutes and flushes immediately on demand',async()=>{
 const t=fakeTimers();
 let clock=1_000_000;
 const written=[];
 const saver=new OfflineSaver({
  store:{write:async record=>{written.push(record);return true;}},
  now:()=>clock,
  requestIdle:t.requestIdle,cancelIdle:t.cancelIdle,setTimer:t.setTimer,clearTimer:t.clearTimer,
 });
 const config={household:'Family'};
 const base=makeSnapshot({updated:'2026-11-08T12:00:00Z'});
 saver.schedule({config,snapshot:base});
 await saver.flush();
 assert.equal(written.length,1);

 // Only updated (plus equivalent errors/hashes copies) changed within 10 minutes: skipped.
 clock+=60_000;
 const sameData={...base,updated:'2026-11-08T12:01:00Z',errors:[],hashes:{...base.hashes}};
 assert.equal(onlyUpdatedChanged({config,snapshot:base},{config,snapshot:sameData}),true);
 assert.equal(saver.schedule({config,snapshot:sameData}),false);
 assert.equal(t.idle.size,0);

 clock+=8*60_000; // 9 min total
 assert.equal(saver.schedule({config,snapshot:{...base,updated:'2026-11-08T12:09:00Z'}}),false);
 assert.equal(t.idle.size,0);

 clock+=60_000; // 10 min total
 const atTen={...base,updated:'2026-11-08T12:10:00Z'};
 assert.equal(saver.schedule({config,snapshot:atTen}),true);
 assert.equal(t.idle.size,1);
 await saver.flush();
 assert.equal(t.idle.size,0);
 assert.equal(written.length,2);
 assert.equal(written[1].snapshot,atTen);

 // Meaningful data change is not throttled even right after a save.
 clock+=5_000;
 const changed={...atTen,updated:'2026-11-08T12:10:05Z',recipes:[{id:'r2',title:'Stew'}]};
 assert.equal(saver.schedule({config,snapshot:changed}),true);
 assert.equal(t.idle.size,1);
 await saver.flush();
 assert.equal(written.length,3);
 assert.equal(written[2].snapshot,changed);
});

test('OfflineSaver never runs deferred or stale-epoch writes after cancel/sign-out and reports failure truthfully',async()=>{
 const t=fakeTimers();
 const written=[],results=[];
 let capturedRun=null;
 const saver=new OfflineSaver({
  store:{write:async record=>{written.push(record);return true;}},
  onResult:ok=>results.push(ok),
  requestIdle:fn=>{capturedRun=fn;return t.requestIdle(fn);},
  cancelIdle:t.cancelIdle,setTimer:t.setTimer,clearTimer:t.clearTimer,
 });
 saver.schedule({config:{},snapshot:makeSnapshot()});
 assert.equal(t.idle.size,1);
 saver.cancel();
 assert.equal(t.idle.size,0);
 // Even if a stale idle callback or pagehide flush runs after sign-out, nothing writes.
 capturedRun();
 await saver.flush();
 await tick();
 assert.equal(written.length,0);
 assert.deepEqual(results,[]);

 // In-flight write cancelled by epoch change does not report stale onResult.
 const gate=deferred();
 const saver2=new OfflineSaver({
  store:{write:()=>gate.promise},
  onResult:ok=>results.push(ok),
  requestIdle:t.requestIdle,cancelIdle:t.cancelIdle,setTimer:t.setTimer,clearTimer:t.clearTimer,
 });
 saver2.schedule({config:{},snapshot:makeSnapshot()});
 const flushing=saver2.flush();
 saver2.cancel();
 gate.resolve(true);
 await flushing;await tick();
 assert.deepEqual(results,[]);

 // Failed write reports false truthfully and does not mark the snapshot saved.
 const failResults=[];
 let failCalls=0;
 const failing=new OfflineSaver({
  store:{write:async()=>{failCalls++;return false;}},
  onResult:ok=>failResults.push(ok),
  requestIdle:t.requestIdle,cancelIdle:t.cancelIdle,setTimer:t.setTimer,clearTimer:t.clearTimer,
 });
 const snap=makeSnapshot();
 failing.schedule({config:{},snapshot:snap});
 await failing.flush();
 assert.deepEqual(failResults,[false]);
 assert.equal(failing.schedule({config:{},snapshot:{...snap,updated:'2026-11-08T12:00:30Z'}}),true);
 await failing.flush();
 assert.equal(failCalls,2);
 assert.deepEqual(failResults,[false,false]);
});
