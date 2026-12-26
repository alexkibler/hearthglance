import test from 'node:test';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {Bridge} from '../bridge.js';

const {window,document,HTMLElement,customElements}=parseHTML('<!doctype html><html><body></body></html>');
window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
Object.assign(globalThis,{window,document,HTMLElement,customElements,localStorage:{getItem:()=>null,setItem(){}}});
await import('../ui/hearthglance-card.js');
const LIST='todo.shopping_list';

test('grocery labels keep updating after a refresh that changes only them',async()=>{
 const grocery=store=>({items:{milk:{store,department:'Dairy'}},stores:[]});
 const snapshot={start:'2026-12-01T00:00:00Z',end:'2027-01-12T00:00:00Z',states:{},calendars:{},todos:{},recipes:[],forecast:[],grocery:grocery('A'),errors:[],hashes:{}};
 const b=new Bridge({snapshot,request:async()=>({grocery:grocery('B')}),save(){},status(){},updated(){},csrf:''});
 const seen=[];
 await b.subscribe(m=>seen.push(m.items.milk.store),{type:'hearthglance_recipes/grocery/subscribe',entity_id:LIST});
 await b.refresh();
 assert.deepEqual(seen,['A','B']);
});

test('an abandoned drag puts the rows back and redraws are held while dragging',()=>{
 const Card=customElements.get('hearthglance-card'),c=new Card();
 c._start=()=>{};
 c.setConfig({people:[{id:'a',name:'A'}],calendars:[{entity:'calendar.a'}],lists:[{entity:LIST,name:'Groceries'}]});
 c._started=true;c._page='list';c._groceryArrange=true;
 c._hass={connected:true,states:{[LIST]:{attributes:{supported_features:8}}}};
 c._tasks[LIST]=['milk','eggs','tea'].map(uid=>({uid,summary:uid,status:'needs_action'}));
 c._renderMain();
 const order=()=>[...c.shadowRoot.querySelectorAll('[data-grocery-uid]')].map(r=>r.dataset.groceryUid);
 assert.deepEqual(order(),['milk','eggs','tea']);
 const rows=[...c.shadowRoot.querySelectorAll('[data-grocery-uid]')];
 c._groceryDrag={row:rows[0],moved:true,stale:false,stop(){}};rows[0].before(rows[1]);
 assert.deepEqual(order(),['eggs','milk','tea']);
 c._renderMain();
 assert.equal(c._groceryDrag.stale,true);assert.deepEqual(order(),['eggs','milk','tea']);
 c._groceryDragEnd(false);
 assert.deepEqual(order(),['milk','eggs','tea']);
});
