// "At a glance" strip shown over the slideshow: a large clock, current weather and the next calendar entry.
// Pure helpers plus a small renderer, so the overlay (and tests) don't need the dashboard card.

const clock=new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit'});
const dateLine=new Intl.DateTimeFormat('en-US',{weekday:'long',month:'long',day:'numeric'});
const dayName=new Intl.DateTimeFormat('en-US',{weekday:'long'});
const startOfDay=date=>{const d=new Date(date);d.setHours(0,0,0,0);return d;};
const addDay=(date,n)=>{const d=startOfDay(date);d.setDate(d.getDate()+n);return d;};

// Earliest event that hasn't finished yet. An event in progress counts. Events are the dashboard's normalized
// ones ({title,start,end,allDay}); anything without usable dates is ignored.
export function nextEvent(events,now=new Date()){
 return (events||[])
  .filter(e=>e&&e.start instanceof Date&&e.end instanceof Date&&!Number.isNaN(+e.start)&&e.end>now)
  .sort((a,b)=>a.start-b.start||Number(b.allDay)-Number(a.allDay)||String(a.title).localeCompare(String(b.title)))[0]||null;
}

// "Now · until 4:00 PM", "Today · 3:30 PM", "Tomorrow · All day", "Friday · 9:00 AM".
export function whenLabel(event,now=new Date()){
 const today=startOfDay(now),tomorrow=addDay(now,1),start=startOfDay(event.start);
 const day=+start<=+today?'Today':+start===+tomorrow?'Tomorrow':dayName.format(event.start);
 if(event.allDay)return `${day} · All day`;
 if(event.start<=now)return `Now · until ${clock.format(event.end)}`;
 return `${day} · ${clock.format(event.start)}`;
}

// What the strip shows for a moment in time. `weather` is {temperature,unit,condition,glyph} or null.
export function glanceModel({now=new Date(),weather=null,events=[]}={}){
 const next=nextEvent(events,now);
 return {
  time:clock.format(now),
  date:dateLine.format(now),
  weather:weather&&Number.isFinite(weather.temperature)?{glyph:weather.glyph||'',text:`${Math.round(weather.temperature)}°${weather.unit||''}`,condition:weather.condition||''}:null,
  event:next?{title:next.title,when:whenLabel(next,now),location:next.location||''}:null,
 };
}

const set=(root,selector,text)=>{const el=root.querySelector(selector);if(el&&el.textContent!==text)el.textContent=text;};

// Writes the model into the strip's elements with textContent only; event titles come from calendars.
export function renderGlance(root,model){
 if(!root)return;
 set(root,'.glance-clock',model.time);
 set(root,'.glance-date',model.date);
 const weather=root.querySelector('.glance-weather');
 if(weather){
  weather.hidden=!model.weather;
  if(model.weather){set(root,'.glance-weather-glyph',model.weather.glyph);set(root,'.glance-weather-temp',model.weather.text);set(root,'.glance-weather-condition',model.weather.condition);}
 }
 const event=root.querySelector('.glance-event');
 if(event){
  event.hidden=!model.event;
  if(model.event){set(root,'.glance-event-title',model.event.title);set(root,'.glance-event-when',model.event.when);set(root,'.glance-event-where',model.event.location);}
 }
}
