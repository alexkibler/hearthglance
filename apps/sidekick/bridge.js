// The UI consumes this small adapter instead of Home Assistant's frontend runtime.
const DATE_ONLY=/^\d{4}-\d{2}-\d{2}$/;
const SECTIONS={'todo/item/subscribe':'todos','hearthglance_recipes/subscribe':'recipes','hearthglance_recipes/grocery/subscribe':'grocery','weather/subscribe_forecast':'forecast','calendar/event/subscribe':'calendars'};
const eventTimes=new WeakMap();
const toMs=v=>typeof v==='string'?Date.parse(v):+new Date(v);
const commandRange=c=>c.type==='calendar/event/subscribe'?`${c.start}|${c.end}`:null;

function eventTime(value) {
  if(value instanceof Date)return value.getTime();
  const v=value&&typeof value==='object'?value.dateTime||value.date:value;
  // Keep all-day dates local, just as the UI does.
  return typeof v==='string'?Date.parse(DATE_ONLY.test(v)?v+'T00:00:00':v):+new Date(v);
}

function eventBounds(event) {
  let bounds=eventTimes.get(event);
  if(!bounds){bounds=[eventTime(event.start),eventTime(event.end)];eventTimes.set(event,bounds);}
  return bounds;
}

export function same(a,b) {
  if(a===b)return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  if(a instanceof Date||b instanceof Date)return a instanceof Date&&b instanceof Date&&a.getTime()===b.getTime();
  if(Array.isArray(a)){
    if(!Array.isArray(b)||a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(!same(a[i],b[i]))return false;
    return true;
  }
  if(Array.isArray(b))return false;
  const keys=Object.keys(a);
  if(keys.length!==Object.keys(b).length)return false;
  for(let i=0;i<keys.length;i++){const k=keys[i];if(!Object.hasOwn(b,k)||!same(a[k],b[k]))return false;}
  return true;
}

export function snapshotRange(now=new Date()) {
  const start=new Date(now.getFullYear(),now.getMonth(),1);
  start.setDate(start.getDate()-start.getDay());
  const end=new Date(start);end.setDate(end.getDate()+42);
  return {start:start.toISOString(),end:end.toISOString()};
}

export function inside(snapshot, command) {
  return Boolean(snapshot && toMs(command.start)>=toMs(snapshot.start) && toMs(command.end)<=toMs(snapshot.end));
}

export function message(snapshot, command) {
  if(command.type==='todo/item/subscribe')return {items:snapshot.todos[command.entity_id]||[]};
  if(command.type==='hearthglance_recipes/subscribe')return {recipes:snapshot.recipes,total:snapshot.recipes.length};
  // Null without the companion integration, so no department controls appear.
  if(command.type==='hearthglance_recipes/grocery/subscribe')return {items:snapshot.grocery?.items||null,...(snapshot.grocery?.stores?{stores:snapshot.grocery.stores}:{})};
  if(command.type==='weather/subscribe_forecast')return {forecast:snapshot.forecast};
  if(command.type==='calendar/event/subscribe'){
    const start=toMs(command.start),end=toMs(command.end),list=snapshot.calendars[command.entity_id]||[],events=[];
    for(let i=0;i<list.length;i++){
      const e=list[i],[s,t]=eventBounds(e);
      if(s<end&&t>start)events.push(e);
    }
    return {events};
  }
  throw new Error('Unsupported subscription');
}

export class Bridge {
  constructor({snapshot,request,save,status,updated,csrf}) {
    this.snapshot=snapshot;this.request=request;this.save=save;this.status=status;this.updated=updated;
    this.csrf=csrf;this.subscriptions=new Set();this.connected=true;this.states=snapshot.states;
    this.refreshSeq=0;this.pending=null;this.pendingSeq=0;
    this.connection={subscribeMessage:(callback,command)=>this.subscribe(callback,command)};
  }
  async subscribe(callback,command) {
    const entry={callback,command,delivered:false,last:null,range:null};this.subscriptions.add(entry);
    try {
      if(command.type==='calendar/event/subscribe'&&!inside(this.snapshot,command))await this.refresh(false,command);
      if(this.subscriptions.has(entry)&&!entry.delivered)this.deliver(entry);
    } catch(error) {this.subscriptions.delete(entry);throw error;}
    return ()=>this.subscriptions.delete(entry);
  }
  deliver(entry) {
    const data=message(this.snapshot,entry.command),range=commandRange(entry.command);
    if(entry.delivered&&same(entry.last,data)){entry.range=range;return;}
    entry.delivered=true;entry.last=data;entry.range=range;
    entry.callback(data);
  }
  async refresh(force=false,range=null) {
    const target=force?++this.refreshSeq:0;
    while(this.pending){
      const pending=this.pending,seq=this.pendingSeq;
      try{await pending;}catch(error){if(error.status===401||(!force&&!inside(this.snapshot,range||this.snapshot)))throw error;}
      const wanted=range||this.snapshot;
      if((!force||seq>=target)&&inside(this.snapshot,wanted))return;
    }
    const wanted=range||this.snapshot,seq=++this.refreshSeq;
    this.pendingSeq=seq;
    let run;
    run=this.pending=(async()=>{
      try {
        const prev=this.snapshot;
        const delta=await this.request('api/snapshot?'+new URLSearchParams({start:wanted.start,end:wanted.end,known:JSON.stringify(prev.hashes||{}),...(force?{refresh:'1'}:{})}));
        const snapshot={...prev,...delta};
        // Retain references to unchanged states so solar checks do not repaint needlessly.
        if(Object.hasOwn(delta,'states')&&delta.states&&delta.states!==this.states){
          const next={...delta.states},prevKeys=Object.keys(this.states||{}),nextKeys=Object.keys(next);
          let changed=prevKeys.length!==nextKeys.length;
          for(let i=0;i<nextKeys.length;i++){
            const id=nextKeys[i];
            if(this.states&&Object.hasOwn(this.states,id)&&same(next[id],this.states[id]))next[id]=this.states[id];
            else changed=true;
          }
          snapshot.states=changed?next:this.states;
        }
        this.snapshot=snapshot;this.states=snapshot.states;this.connected=true;this.save(snapshot);
        const rangeChanged=snapshot.start!==prev.start||snapshot.end!==prev.end;
        for(const entry of this.subscriptions){
          const section=SECTIONS[entry.command.type],cal=entry.command.type==='calendar/event/subscribe';
          if(cal&&!entry.delivered&&!inside(snapshot,entry.command))continue;
          if(!entry.delivered||(section&&Object.hasOwn(delta,section))||(cal&&(rangeChanged||entry.range!==commandRange(entry.command)))){
            this.deliver(entry);
          }
        }
        this.updated();this.status(true,snapshot);
      } catch(error) {
        if(error.status===401)throw error;
        this.connected=false;this.updated();this.status(false,this.snapshot);
        if(!inside(this.snapshot,wanted))throw new Error('These dates are not saved. Connect to load them.');
      } finally {
        if(this.pending===run)this.pending=null;
      }
    })();
    return run;
  }
  async write(path,body) {
    if(!this.connected)throw new Error('You are offline. Reconnect before saving.');
    const result=await this.request(path,{method:'POST',body:JSON.stringify(body),headers:{'X-HG-CSRF':this.csrf}});
    // A confirmed write must never be retried if the following read fails.
    try{await this.refresh(true);}catch(error){if(error.status===401)throw error;}
    return result;
  }
  callWS(command){return this.write('api/command',command);}
  callService(domain,service,data,target){return this.write('api/service',{domain,service,data,target});}
  async callApi(method,path) {
    if(method!=='GET'||!path.startsWith('calendars/'))throw new Error('Unsupported read');
    const [resource,query]=path.split('?'),params=new URLSearchParams(query);
    const command={type:'calendar/event/subscribe',entity_id:resource.split('/')[1],start:params.get('start'),end:params.get('end')};
    if(!inside(this.snapshot,command)) {
      if(!this.connected)throw new Error('These dates are not saved. Connect to load them.');
      return this.request('api/calendar?'+new URLSearchParams({entity:command.entity_id,start:command.start,end:command.end}));
    }
    return message(this.snapshot,command).events;
  }
}
