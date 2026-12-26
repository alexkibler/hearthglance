import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {Bridge} from '../apps/sidekick/bridge.js';
import {dateKey,localDate,addDays,rangeFor,normalizeEvent,eventsOn,eventsByDay,uniqueEvents,taskMeta} from '../src/model.js';

const {window,document}=parseHTML('<!doctype html><html><body></body></html>');
if(!window.HTMLElement.prototype.attachShadow){
 window.HTMLElement.prototype.attachShadow=function(){
  const root=document.createElement('div');
  Object.defineProperty(this,'shadowRoot',{value:root,configurable:true});
  return root;
 };
}
if(!window.HTMLElement.prototype.toggleAttribute){
 window.HTMLElement.prototype.toggleAttribute=function(name,force){
  const next=arguments.length===1?!this.hasAttribute(name):Boolean(force);
  if(next)this.setAttribute(name,'');else this.removeAttribute(name);
  return next;
 };
}
if(!window.Element.prototype.scrollIntoView)window.Element.prototype.scrollIntoView=()=>{};
if(!window.HTMLElement.prototype.focus)window.HTMLElement.prototype.focus=()=>{};
Object.defineProperty(document,'hidden',{value:false,writable:true,configurable:true});
window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
Object.assign(globalThis,{
 window,document,HTMLElement:window.HTMLElement,customElements:window.customElements,
 CustomEvent:window.CustomEvent,localStorage:{getItem:()=>null,setItem(){}},
});

await import('../src/hearthglance-card.js');

const wait=(ms=20)=>new Promise(r=>setTimeout(r,ms));
const tick=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};

function makeConfig(calendarCount=5){
 const calendars=Array.from({length:calendarCount},(_,i)=>({
  entity:`calendar.cal_${i}`,name:`Calendar ${i}`,person:i%2?'pat':'alex',
 }));
 return {
  people:[
   {id:'alex',name:'Alex',todo:'todo.alex'},
   {id:'pat',name:'Pat',todo:'todo.pat'},
  ],
  calendars,
  lists:[{entity:'todo.shop',name:'Groceries'}],
  weather:'weather.home',
 };
}

function makeSnapshot(config,baseDate=new Date()){
 const month=rangeFor('month',baseDate);
 const start=addDays(month.start,-7),end=addDays(month.end,14);
 const calendars={};
 for(let c=0;c<config.calendars.length;c++){
  const events=[];
  for(let i=0;i<45;i++){
   const day=addDays(month.start,i%42);
   if(i%5===0){
    events.push({uid:`e-${c}-${i}`,summary:`All-day ${c}-${i}`,start:dateKey(day),end:dateKey(addDays(day,1))});
   }else{
    const s=new Date(day.getFullYear(),day.getMonth(),day.getDate(),8+(i%10),0,0);
    const e=new Date(s.getTime()+3600000);
    events.push({uid:`e-${c}-${i}`,summary:`Event ${c}-${i}`,start:s.toISOString(),end:e.toISOString()});
   }
  }
  calendars[config.calendars[c].entity]=events;
 }
 const forecast=Array.from({length:7},(_,i)=>({
  datetime:addDays(baseDate,i).toISOString(),condition:'sunny',temperature:70+i,templow:55+i,
 }));
 return {
  start:start.toISOString(),end:end.toISOString(),
  states:{'weather.home':{state:'sunny',attributes:{temperature:72,temperature_unit:'F'}}},
  calendars,
  todos:{
   'todo.alex':[{uid:'a1',summary:'Dishes',status:'needs_action',description:JSON.stringify({hearthglance:{repeat:'daily'}})},
    {uid:'a2',summary:'Sweep',status:'needs_action',description:''}],
   'todo.pat':[{uid:'p1',summary:'Trash',status:'needs_action',description:''}],
   'todo.shop':[{uid:'s1',summary:'Milk',status:'needs_action'}],
  },
  recipes:[],forecast,errors:[],updated:baseDate.toISOString(),
 };
}

function mountCard(config,bridge){
 const card=document.createElement('hearthglance-card');
 card._standalone=true;
 card.setConfig(config);
 document.body.append(card);
 card.hass={
  connected:bridge.connected,states:bridge.states,connection:bridge.connection,
  callWS:cmd=>bridge.callWS(cmd),callApi:(...args)=>bridge.callApi(...args),
  callService:(...args)=>bridge.callService(...args),
 };
 return card;
}

test('format caches Intl.DateTimeFormat instances across desktop and mobile renders',async()=>{
 const OrigDTF=Intl.DateTimeFormat;
 let constructions=0;
 Intl.DateTimeFormat=function(...args){constructions++;return new OrigDTF(...args);};
 const config=makeConfig(5);
 const bridge=new Bridge({snapshot:makeSnapshot(config),request:async()=>({}),save(){},status(){},updated(){},csrf:'t'});
 const card=mountCard(config,bridge);
 try{
  await wait();
  card._page='calendar';card._view='month';
  card._renderMain();
  assert.ok(constructions<20,`expected small cached formatter set, got ${constructions}`);
  constructions=0;
  // Re-rendering month view with 5x45 events reuses every cached formatter.
  card._renderMain();
  assert.equal(constructions,0);
  // Week view (including same-month toolbar passing month:undefined) warms once and reuses thereafter.
  card._view='week';
  card._date=new Date(2026,9,20);
  card._renderMain();
  card._mobile=true;
  card._renderShell();
  card._view='month';card._renderMain();
  card._view='week';card._renderMain();
  card._updateClock();
  constructions=0;
  card._view='month';card._renderMain();
  card._view='week';card._renderMain();
  card._updateClock();
  assert.equal(constructions,0);
 }finally{
  card.remove();
  Intl.DateTimeFormat=OrigDTF;
 }
});

test('navigation with five calendars answering from snapshot produces one rebuild and keeps eventIndex aligned',async()=>{
 const config=makeConfig(5);
 const bridge=new Bridge({snapshot:makeSnapshot(config),request:async()=>({}),save(){},status(){},updated(){},csrf:'t'});
 const card=mountCard(config,bridge);
 let renders=0;
 const origRender=card._renderMain;
 card._renderMain=function(){renders++;return origRender.call(this);};
 try{
  await wait();
  renders=0;
  // Open Calendar (month view) with 5 calendars answering immediately.
  const calNav=card.shadowRoot.querySelector('.nav[data-page="calendar"]');
  await card._click({target:calNav});
  await wait();
  assert.equal(renders,1);
  assert.equal(card._loading,false);
  const firstBtn=card.shadowRoot.querySelector('.month-event');
  assert.ok(firstBtn);
  const expectedTitle=firstBtn.getAttribute('title');
  await card._click({target:firstBtn});
  assert.equal(card._selectedEvent?.title,expectedTitle);
  card._closeModal();

  // Switch to week view, then click Next week (which also runs 5 today fetches).
  renders=0;
  const weekBtn=card.shadowRoot.querySelector('[data-action="view"][data-view="week"]');
  await card._click({target:weekBtn});
  await wait();
  assert.equal(renders,1);

  renders=0;
  const nextBtn=card.shadowRoot.querySelector('[data-action="next"]');
  await card._click({target:nextBtn});
  await wait();
  assert.equal(renders,1);
  assert.equal(card._loading,false);
  assert.equal(Object.keys(card._todayEvents).length,5);
 }finally{
  card.remove();
 }
});

test('slow calendars paint promptly without stale events, keep useful events when narrowing, and cancel on _stop',async()=>{
 const config=makeConfig(3);
 const card=document.createElement('hearthglance-card');
 card.setConfig(config);
 document.body.append(card);
 const pending=[];
 card.hass={
  connected:true,states:{'weather.home':{state:'sunny',attributes:{temperature:70,temperature_unit:'F'}}},
  connection:{
   subscribeMessage(cb,cmd){
    if(cmd.type==='calendar/event/subscribe')return new Promise(resolve=>pending.push({cb,cmd,resolve}));
    return Promise.resolve(()=>{});
   },
  },
  callApi:async()=>[],
 };
 let renders=0;
 const origRender=card._renderMain;
 card._renderMain=function(){renders++;return origRender.call(this);};
 const origRAF=globalThis.requestAnimationFrame;
 const origCAF=globalThis.cancelAnimationFrame;
 try{
  // Initial load on week 1: prompt first paint while pending.
  await wait();
  assert.equal(card._loading,true);
  assert.match(card.shadowRoot.querySelector('.main').innerHTML,/Loading…/);
  const week1Day=dateKey(card._date);
  for(const p of pending.splice(0)){
   p.cb({events:[{uid:'w1',summary:'Week 1 Event',start:week1Day,end:dateKey(addDays(localDate(week1Day),1))}]});
   p.resolve(()=>{});
  }
  await wait();
  assert.equal(card._loading,false);
  assert.match(card.shadowRoot.querySelector('.main').innerHTML,/Week 1 Event/);

  // Navigate to next week (disjoint unloaded range): must NOT show Week 1 Event while loading.
  renders=0;
  await card._click({target:card.shadowRoot.querySelector('[data-action="next"]')});
  await wait();
  assert.equal(renders,1);
  assert.equal(card._loading,true);
  assert.doesNotMatch(card.shadowRoot.querySelector('.main').innerHTML,/Week 1 Event/);
  assert.match(card.shadowRoot.querySelector('.main').innerHTML,/Loading…/);

  // Resolve next week: all 3 calendars coalesce into one render.
  renders=0;
  const week2Day=dateKey(card._date);
  for(const p of pending.splice(0)){
   p.cb({events:[{uid:'w2',summary:'Week 2 Event',start:week2Day,end:dateKey(addDays(localDate(week2Day),1))}]});
   p.resolve(()=>{});
  }
  await wait();
  assert.equal(renders,1);
  assert.equal(card._loading,false);
  assert.match(card.shadowRoot.querySelector('.main').innerHTML,/Week 2 Event/);

  // Narrowing Week -> Day inside that loaded week keeps already-loaded events without flashing empty.
  renders=0;
  await card._click({target:card.shadowRoot.querySelector('[data-action="view"][data-view="day"]')});
  await wait();
  assert.equal(renders,1);
  assert.equal(card._loading,true);
  assert.match(card.shadowRoot.querySelector('.main').innerHTML,/Week 2 Event/);

  // Hidden page with non-firing requestAnimationFrame still renders.
  let rafCalls=0;
  globalThis.requestAnimationFrame=()=>{rafCalls++;return rafCalls;};
  globalThis.cancelAnimationFrame=()=>{};
  document.hidden=true;
  renders=0;
  card._scheduleRender();
  await wait();
  assert.equal(renders,1);
  assert.equal(rafCalls,0);

  // _stop cancels any scheduled render.
  renders=0;
  card._scheduleRender();
  card._stop();
  await wait();
  assert.equal(renders,0);
 }finally{
  document.hidden=false;
  globalThis.requestAnimationFrame=origRAF;
  globalThis.cancelAnimationFrame=origCAF;
  card.remove();
 }
});

test('optimistic _toggleTask handles stale deliveries, double taps, independent items, server-wins, and rollback',async()=>{
 const config=makeConfig(1);
 const snap=makeSnapshot(config);
 const alexItems=Object.freeze(snap.todos['todo.alex'].map(i=>Object.freeze({...i})));
 const card=document.createElement('hearthglance-card');
 card.setConfig(config);
 document.body.append(card);
 const todoCallbacks=new Map();
 const writes=[];
 card.hass={
  connected:true,states:snap.states,
  connection:{
   async subscribeMessage(cb,cmd){
    if(cmd.type==='todo/item/subscribe'){
     todoCallbacks.set(cmd.entity_id,cb);
     cb({items:cmd.entity_id==='todo.alex'?alexItems:(snap.todos[cmd.entity_id]||[])});
    }else if(cmd.type==='calendar/event/subscribe')cb({events:[]});
    return ()=>{};
   },
  },
  callApi:async()=>[],
  callService(domain,service,data,target){
   return new Promise((resolve,reject)=>writes.push({domain,service,data,target,resolve,reject}));
  },
 };
 try{
  await wait();
  card._page='tasks';
  card._renderMain();

  // 1. Tap a1: updates immediately with status + completed_on metadata, without mutating snapshot objects.
  const btn1=card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]');
  const p1=card._toggleTask('todo.alex','a1',btn1);
  assert.equal(writes.length,1);
  assert.equal(writes[0].data.status,'completed');
  const expectedDesc=writes[0].data.description;
  assert.equal(taskMeta({description:expectedDesc}).completed_on,dateKey(new Date()));
  assert.equal(taskMeta({description:expectedDesc}).repeat,'daily');
  assert.equal(alexItems[0].status,'needs_action');
  assert.equal(card._tasks['todo.alex'][0].status,'completed');
  assert.equal(card._tasks['todo.alex'][0].description,expectedDesc);
  assert.equal(card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]').getAttribute('aria-pressed'),'true');

  // 2. Double tap while in flight sends no duplicate write.
  await card._toggleTask('todo.alex','a1',card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]'));
  assert.equal(writes.length,1);

  // 3. Stale delivery carrying old value for a1 must not flip a1 back, while updating unrelated items.
  const staleDelivery=Object.freeze([
   Object.freeze({...alexItems[0]}),
   Object.freeze({...alexItems[1],summary:'Sweep floor'}),
  ]);
  todoCallbacks.get('todo.alex')({items:staleDelivery});
  await wait();
  assert.equal(card._tasks['todo.alex'][0].status,'completed');
  assert.equal(card._tasks['todo.alex'][1].summary,'Sweep floor');
  assert.equal(card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]').getAttribute('aria-pressed'),'true');

  // 4. Different item a2 is independent while a1 is still in flight.
  const p2=card._toggleTask('todo.alex','a2',card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a2"]'));
  assert.equal(writes.length,2);
  assert.equal(card._tasks['todo.alex'][1].status,'completed');

  // 5. Failure on a1 rolls back ONLY a1 from last delivered items and shows toast; a2 stays optimistic.
  writes[0].reject(new Error('Network down'));
  await p1;
  assert.equal(card._tasks['todo.alex'][0].status,'needs_action');
  assert.equal(card._tasks['todo.alex'][1].status,'completed');
  assert.equal(card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]').getAttribute('aria-pressed'),'false');
  assert.equal(card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a2"]').getAttribute('aria-pressed'),'true');
  assert.match(card.shadowRoot.querySelector('#toast-root').innerHTML,/Could not save: Network down/);

  // 6. Write resolves without a new delivery (unexpected server value / Bridge suppressed unchanged delivery):
  //    server data wins immediately from last delivered items.
  writes[1].resolve();
  await p2;
  assert.equal(card._tasks['todo.alex'][1].status,'needs_action');
  assert.equal(card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a2"]').getAttribute('aria-pressed'),'false');

  // 7. Happy path: delivery confirms completed before write resolves -> stays completed.
  const p3=card._toggleTask('todo.alex','a1',card.shadowRoot.querySelector('[data-action="toggle-task"][data-uid="a1"]'));
  assert.equal(writes.length,3);
  const confirmed=Object.freeze([
   Object.freeze({...alexItems[0],status:'completed',description:writes[2].data.description}),
   Object.freeze({...alexItems[1],summary:'Sweep floor'}),
  ]);
  todoCallbacks.get('todo.alex')({items:confirmed});
  writes[2].resolve();
  await p3;
  await tick();
  assert.equal(card._tasks['todo.alex'][0].status,'completed');
  assert.equal(card._pendingToggles.size,0);
 }finally{
  card.remove();
 }
});

test('eventsByDay matches eventsOn across DST days, multi-day and tie-breaking; _updateClock skips unchanged weather',async()=>{
 process.env.TZ='America/New_York';
 const cal={entity:'calendar.t',person:'alex'};
 const ev=(summary,start,end)=>normalizeEvent({summary,start,end},cal);
 const events=[
  ev('Trip','2026-11-01','2026-11-03'),
  ev('Late fall-back','2026-11-01T23:30:00-05:00','2026-11-02T00:30:00-05:00'),
  ev('Beta','2026-11-02T09:00:00-05:00','2026-11-02T10:00:00-05:00'),
  ev('Alpha','2026-11-02T09:00:00-05:00','2026-11-02T10:00:00-05:00'),
  ev('Spring forward','2026-03-08T23:30:00-04:00','2026-03-09T00:30:00-04:00'),
 ];
 for(const sample of [localDate('2026-11-01'),localDate('2026-03-08')]){
  const days=rangeFor('month',sample).days;
  const buckets=eventsByDay(events,days);
  assert.deepEqual(buckets,days.map(d=>eventsOn(events,d)));
 }
 assert.equal(uniqueEvents([events[2],ev('beta','2026-11-02T09:00:00-05:00','2026-11-02T10:00:00-05:00')]).length,1);

 const config=makeConfig(1);
 const bridge=new Bridge({snapshot:makeSnapshot(config),request:async()=>({}),save(){},status(){},updated(){},csrf:'t'});
 const card=mountCard(config,bridge);
 try{
  await wait();
  const weatherEl=card.shadowRoot.querySelector('.weather');
  const firstNode=weatherEl.firstChild;
  assert.ok(firstNode);
  card._updateClock();
  assert.equal(weatherEl.firstChild,firstNode);
  card._hass={...card._hass,states:{'weather.home':{state:'rainy',attributes:{temperature:61,temperature_unit:'F'}}}};
  card._updateClock();
  assert.notEqual(weatherEl.firstChild,firstNode);
  assert.match(weatherEl.innerHTML,/61°/);
 }finally{
  card.remove();
 }
});
