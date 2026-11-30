import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {nextEvent,whenLabel,glanceModel,renderGlance} from '../ui/glance.js';

const at=(h,m=0,day=0)=>new Date(2026,10,30+day,h,m);
const ev=(title,start,end,extra={})=>({title,start,end,allDay:false,...extra});

test('next event is the earliest one that has not finished, including one in progress',()=>{
 const now=at(10);
 const events=[ev('Later',at(15),at(16)),ev('Over',at(8),at(9)),ev('Ongoing',at(9,30),at(11)),ev('Tomorrow',at(9,0,1),at(10,0,1))];
 assert.equal(nextEvent(events,now).title,'Ongoing');
 assert.equal(nextEvent(events.filter(e=>e.title!=='Ongoing'),now).title,'Later');
 assert.equal(nextEvent([ev('Over',at(8),at(9))],now),null);
 assert.equal(nextEvent(undefined,now),null);
});

test('when labels read naturally',()=>{
 const now=at(10);
 assert.equal(whenLabel(ev('a',at(15,30),at(16)),now),'Today · 3:30 PM');
 assert.equal(whenLabel(ev('a',at(9),at(11)),now),'Now · until 11:00 AM');
 assert.equal(whenLabel(ev('a',at(9),at(10),{allDay:true}),now),'Today · All day');
 assert.equal(whenLabel(ev('a',at(0,0,1),at(0,0,2),{allDay:true}),now),'Tomorrow · All day');
 assert.equal(whenLabel(ev('a',at(9,0,3),at(10,0,3)),now),'Thursday · 9:00 AM');
});

test('model and renderer fill the strip, hide missing parts, and never inject markup',()=>{
 const {document}=parseHTML('<div class="slideshow-glance"><time class="glance-clock"></time><p class="glance-date"></p><p class="glance-weather" hidden><span class="glance-weather-glyph"></span><span class="glance-weather-temp"></span><span class="glance-weather-condition"></span></p><p class="glance-event" hidden><span class="glance-event-when"></span><strong class="glance-event-title"></strong><span class="glance-event-where"></span></p></div>');
 const root=document.querySelector('.slideshow-glance');
 renderGlance(root,glanceModel({now:at(14,5),weather:{temperature:71.6,unit:'F',condition:'Sunny',glyph:'☀'},events:[ev('<img src=x onerror=alert(1)>',at(15),at(16),{location:'Gym'})]}));
 assert.equal(root.querySelector('.glance-clock').textContent,'2:05 PM');
 assert.equal(root.querySelector('.glance-date').textContent,'Monday, November 30');
 assert.equal(root.querySelector('.glance-weather').hidden,false);
 assert.equal(root.querySelector('.glance-weather-temp').textContent,'72°F');
 assert.equal(root.querySelector('.glance-event-title').textContent,'<img src=x onerror=alert(1)>');
 assert.equal(root.querySelector('.glance-event img'),null);
 assert.equal(root.querySelector('.glance-event-when').textContent,'Today · 3:00 PM');
 renderGlance(root,glanceModel({now:at(14,5),weather:null,events:[]}));
 assert.equal(root.querySelector('.glance-weather').hidden,true);
 assert.equal(root.querySelector('.glance-event').hidden,true);
});
