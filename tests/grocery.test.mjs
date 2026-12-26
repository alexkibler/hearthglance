import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseHTML} from 'linkedom';
import {grocerySections} from '../src/grocery.js';

const list={entity:'todo.shopping_list',name:'Groceries',store:'Test North',departments:['Produce','Bread','Dairy']};
const items=[{uid:'m',summary:'1 gallon milk',status:'needs_action'},{uid:'x',summary:'Candles',status:'needs_action'},{uid:'a',summary:'Apples',status:'needs_action'},{uid:'b',summary:'Bread rolls',status:'needs_action'},{uid:'c',summary:'Butter',status:'completed'}];
const labels={m:{store:'Test North',department:'Dairy'},a:{department:'Produce'},b:{store:'Elsewhere',department:'Bread'},x:{department:'Removed aisle'},c:{department:'Dairy'}};
const ids=found=>found.map(i=>i.uid);

test('grouping follows the configured order, keeps list order inside, and puts unassigned last',()=>{
 const groups=grocerySections(items.slice(0,4),list,labels);
 assert.deepEqual(groups.map(g=>g.name),['Produce','Dairy','Unassigned']);
 assert.deepEqual(groups.map(g=>ids(g.items)),[['a'],['m'],['x','b']]);
 assert.deepEqual(ids(items),['m','x','a','b','c']);
});

const elements=new Map(),stored=new Map();
globalThis.HTMLElement=class{toggleAttribute(){} attachShadow(){this.shadowRoot={addEventListener(){},removeEventListener(){},querySelector(){return null;},querySelectorAll(){return [];}};}};
globalThis.window={matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}})};
globalThis.customElements={get:n=>elements.get(n),define:(n,c)=>elements.set(n,c)};
globalThis.localStorage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,v)};
globalThis.FormData=class{constructor(form){this.values=form.values;}get(k){return this.values[k]??null;}has(k){return k in this.values;}};

// The HA card and the standalone phone app each carry a copy of the card; both must behave the same.
const builds={'Home Assistant card':'src','standalone app':'apps/sidekick/ui'};

test('both front ends ship the same grocery module and configuration rules',async()=>{
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 for(const file of ['grocery.js','config.js'])assert.equal(await read('apps/sidekick/ui/'+file),await read('src/'+file));
});

for(const [name,dir] of Object.entries(builds)){
 elements.clear();
 await import(`../${dir}/hearthglance-card.js`);
 const {normalizeConfig}=await import(`../${dir}/config.js`);
 const Card=elements.get('hearthglance-card');
 const setup=(prefs={},configured=list)=>{
  stored.clear();
  const c=new Card();
  c._config={people:[],lists:[configured,{entity:'todo.other',name:'Other'}]};
  c._prefs={...prefs};c._hidden=new Set();c._storageKey='test';c._grocery=structuredClone(labels);
  c._mobileListOpen=true;c._page='list';c._list=0;c._tasks={'todo.shopping_list':structuredClone(items),'todo.other':[{uid:'o',summary:'Stamp',status:'needs_action'}]};
  c._renderMain=()=>{};c._toast=message=>{c.toast=message;};c._closeModal=()=>{};
  c.commands=[];c._hass={connected:true,states:{'todo.shopping_list':{attributes:{supported_features:15}},'todo.other':{attributes:{supported_features:15}}},
   callWS:async command=>{c.commands.push(command);},callService:async(...args)=>{c.commands.push(args);}};
  return c;
 };
 const views=c=>[c._phoneLists(),c._listsPage()];
 const order=(html,...texts)=>{const at=texts.map(t=>html.indexOf(t));assert.ok(at.every((n,i)=>n>=0&&(!i||n>at[i-1])),`${texts} in ${at}`);};
 const click=(c,action,dataset={})=>c._groceryClick(action,{dataset});

 test(`${name}: one configured store is accepted and half a configuration is refused`,()=>{
  const config=entry=>normalizeConfig({people:[{id:'f',name:'F'}],calendars:[{entity:'calendar.f'}],lists:[entry]}).lists[0];
  assert.deepEqual(config(list),list);
  assert.deepEqual(config({entity:'todo.shopping_list',name:'G'}),{entity:'todo.shopping_list',name:'G'});
  for(const bad of [{store:'A'},{departments:['A']},{store:'A',departments:[]},{store:'A',departments:['X','X']}])assert.throws(()=>config({entity:'todo.shopping_list',...bad}));
 });

 test(`${name}: manual is the existing list, and by department only regroups what is shown`,async()=>{
  const c=setup();
  for(const html of views(c)){
   assert.match(html,/aria-pressed="true">Manual/);
   order(html,'Edit 1 gallon milk','Edit Candles','Edit Apples','Edit Bread rolls','Completed (1)');
   assert.doesNotMatch(html,/grocery-department|grocery-handle/);
  }
  await click(c,'grocery-sort',{mode:'department'});
  for(const html of views(c)){
   order(html,'Produce','Edit Apples','Dairy','Edit 1 gallon milk','Unassigned','Edit Candles','Edit Bread rolls','Completed (1)');
   assert.doesNotMatch(html,/Arrange/);
  }
  assert.deepEqual(JSON.parse(stored.get('test')),{grocerySort:'department',hidden:[]});
  await click(c,'grocery-sort',{mode:'manual'});
  assert.deepEqual(ids(c._tasks['todo.shopping_list']),ids(items));
  assert.deepEqual(c.commands,[],'switching modes writes nothing to Home Assistant');
  c._list=1;for(const html of views(c))assert.doesNotMatch(html,/By department|Arrange/);
 });

 test(`${name}: new items show at the end of manual and under Unassigned`,()=>{
  const c=setup();c._tasks['todo.shopping_list'].push({uid:'n',summary:'Paper towels',status:'needs_action'});
  for(const html of views(c))order(html,'Edit Bread rolls','Edit Paper towels');
  c._prefs.grocerySort='department';
  for(const html of views(c))order(html,'Unassigned','Edit Candles','Edit Paper towels');
 });

 test(`${name}: arranging uses Home Assistant's own move and rolls back if it fails`,async()=>{
  const c=setup();
  await click(c,'grocery-arrange');
  for(const html of views(c)){assert.match(html,/Move 1 gallon milk up" disabled/);assert.match(html,/Move Bread rolls down" disabled/);}
  await click(c,'grocery-down',{uid:'m'});
  await click(c,'grocery-up',{uid:'a'});
  await click(c,'grocery-up',{uid:'a'});
  const move={type:'todo/item/move',entity_id:'todo.shopping_list'};
  assert.deepEqual(c.commands,[{...move,uid:'m',previous_uid:'x'},{...move,uid:'a',previous_uid:'x'},{...move,uid:'a'}]);
  assert.deepEqual(ids(c._tasks['todo.shopping_list']),['a','x','m','b','c']);
  c._hass.callWS=async()=>{throw new Error('Connection lost');};
  await click(c,'grocery-down',{uid:'a'});
  assert.deepEqual(ids(c._tasks['todo.shopping_list']),['a','x','m','b','c']);assert.match(c.toast,/Connection lost/);
 });

 test(`${name}: dragging moves the item to where it is dropped`,()=>{
  const c=setup();
  const {document}=parseHTML(`<main><div></div>${['m','x','a'].map(uid=>`<div data-grocery-uid="${uid}"></div>`).join('')}<div></div></main>`);
  const rows=()=>[...document.querySelectorAll('[data-grocery-uid]')];
  for(const row of rows())row.getBoundingClientRect=()=>({top:rows().indexOf(row)*50,height:50});
  const row=rows()[0],moves=[];c._groceryMove=(...args)=>moves.push(args);
  c._groceryDrag={row,y:130,moved:false,stop(){}};c._groceryDragOver();
  assert.deepEqual(rows().map(r=>r.dataset.groceryUid),['x','a','m']);
  c._groceryDragEnd(true);assert.deepEqual(moves,[['m','a',true]]);
  c._groceryDrag={row,y:10,moved:false,stop(){}};c._groceryDragOver();c._groceryDragEnd(false);
  assert.equal(moves.length,1,'a cancelled drag saves nothing');
 });

 test(`${name}: the existing edit dialog gains optional store and department fields`,async()=>{
  const c=setup();let html='';c._openModal=(title,markup)=>{html=markup;};
  const submit=async values=>{const form={dataset:{form:'task'},values,querySelector:s=>s==='.form-error'?{}:null,querySelectorAll:()=>[]};await c._submit({preventDefault(){},target:{closest:()=>form}});};
  const open=uid=>c._taskForm({entity:'todo.shopping_list',item:c._tasks['todo.shopping_list'].find(i=>i.uid===uid)});
  open('a');assert.match(html,/Store \(optional\)/);assert.match(html,/<option value="Produce" selected>/);
  await submit({title:'Apples',grocery_store:'',grocery_department:'Produce'});
  assert.equal(c.commands.length,1,'an untouched label is not rewritten');
  open('a');await submit({title:'Apples',grocery_store:'Test North',grocery_department:'Bread'});
  assert.deepEqual(c.commands.slice(1),[['todo','update_item',{item:'a',rename:'Apples'},{entity_id:'todo.shopping_list'}],{type:'hearthglance_recipes/grocery/set',entity_id:'todo.shopping_list',uid:'a',store:'Test North',department:'Bread'}]);
  c._taskForm({entity:'todo.shopping_list'});assert.doesNotMatch(html,/Department/);
  c._taskForm({entity:'todo.other',item:c._tasks['todo.other'][0]});assert.doesNotMatch(html,/Department/);
 });

 test(`${name}: existing groceries can be moved to a store other than Aldi`,async()=>{
  const c=setup();
  c._groceryStores=[{name:'Aldi',label:list.store},{name:'Costco',label:'Costco'},{name:'Walmart',label:'Walmart'},{name:'Giant Eagle',label:'Giant Eagle'},{name:'BiLo',label:'BiLo'}];
  const html=c._groceryFields('todo.shopping_list',items[0]);
  for(const name of ['Aldi','Costco','Walmart','Giant Eagle','BiLo'])assert.ok(html.includes('>'+name+'</option>'),name);
  await c._saveGrocery(k=>({grocery_store:'Costco',grocery_department:'Dairy'})[k]);
  assert.deepEqual(c.commands,[{type:'hearthglance_recipes/grocery/set',entity_id:'todo.shopping_list',uid:'m',store:'Costco',department:null}]);
 });

 test(`${name}: checking off still updates the original Home Assistant item`,async()=>{
  for(const grocerySort of ['manual','department']){
   const c=setup({grocerySort}),control={dataset:{action:'toggle-task',entity:'todo.shopping_list',uid:'m'},disabled:false};
   await c._click({target:{classList:{contains:()=>false},closest:()=>control}});
   assert.deepEqual(c.commands,[['todo','update_item',{item:'m',status:'completed'},{entity_id:'todo.shopping_list'}]]);
  }
 });

 test(`${name}: without the companion integration there are no departments, and the list still works`,async()=>{
  const c=setup({grocerySort:'department'});c._started=true;c._sessionGeneration=1;
  c._hass.connection={subscribeMessage:async()=>{throw {code:'unknown_command'};}};
  await c._startGrocery(1);
  assert.equal(c._grocery,null);
  for(const html of views(c)){
   assert.doesNotMatch(html,/By department|grocery-department/);
   assert.match(html,/Arrange/);assert.match(html,/data-action="toggle-task"/);
   order(html,'Edit 1 gallon milk','Edit Candles','Edit Apples','Completed (1)');
  }
  let form='';c._openModal=(title,markup)=>{form=markup;};
  c._taskForm({entity:'todo.shopping_list',item:items[0]});assert.doesNotMatch(form,/Department/);
 });

 test(`${name}: a list without a configured store or reorder support looks as before`,()=>{
  const c=setup({grocerySort:'department'},{entity:'todo.shopping_list',name:'Groceries'});
  c._hass.states['todo.shopping_list'].attributes.supported_features=7;
  for(const html of views(c))assert.doesNotMatch(html,/grocery-/);
 });
}
