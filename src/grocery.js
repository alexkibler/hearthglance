import {escapeHTML as esc} from './model.js';

// Additions to the existing Groceries list: optional store and department per item, a display-only
// department grouping, and reordering through Home Assistant's own to-do move.
const entity = 'todo.shopping_list';
const prefix = 'hearthglance_recipes/grocery';
const canMove = 8; // TodoListEntityFeature.MOVE_TODO_ITEM

export function groceryDepartment(item, list, labels={}) {
 const {store,department}=labels[item.uid]||{};
 return (!store||store===list.store)&&list.departments.includes(department)?department:null;
}

// Grouping only: list order is kept inside each department and nothing is written back.
export function grocerySections(items, list, labels) {
 const groups=new Map([...list.departments,null].map(name=>[name,[]]));
 for(const item of items)groups.get(groceryDepartment(item,list,labels)).push(item);
 return [...groups].filter(([,found])=>found.length).map(([name,found])=>({name:name||'Unassigned',items:found}));
}

export const groceryStyles = `
.grocery-modes{display:flex;align-items:center;gap:8px;margin:0 0 8px}
.grocery-modes button{min-height:44px;min-width:44px;white-space:nowrap}
.grocery-modes .view-switch{flex:none;width:auto;margin:0}
.grocery-modes .view-switch button{flex:1 0 auto;padding-left:14px;padding-right:14px}
.grocery-modes>.btn{flex:none;margin-left:auto}
.grocery-department{margin:14px 0 4px;font-size:.85rem;font-weight:700}
.grocery-arrange{display:flex;align-items:center;gap:6px;min-height:56px;border-bottom:1px solid var(--line);background:var(--surface)}
.grocery-arrange strong{flex:1;min-width:0;overflow-wrap:anywhere}
.grocery-arrange button{flex:none;width:44px;height:44px}
.grocery-handle{flex:none;display:flex;align-items:center;justify-content:center;width:44px;height:56px;font-size:1.4rem;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.grocery-arrange.dragging{box-shadow:0 4px 16px rgba(0,0,0,.25);position:relative;z-index:1;cursor:grabbing}
`;

export function groceryMethods({button}) {
 return {
  async _startGrocery(session){
   this._grocery=null;
   try{
    const unsub=await this._hass.connection.subscribeMessage(message=>{
     if(session!==this._sessionGeneration)return;
     this._grocery=message.items||null;
     this._groceryStores=message.stores||[];
     if(this._page==='list')this._renderMain();
    },{type:prefix+'/subscribe',entity_id:entity});
    if(this._started&&session===this._sessionGeneration)this._unsubs.push(unsub);else unsub();
   }catch{
    // No companion integration (or no read access): the list stays as it was.
    if(session===this._sessionGeneration){this._grocery=null;if(this._page==='list')this._renderMain();}
   }
  },
  // The configured store, when labels for it can be read.
  _groceryList(){
   return this._grocery?this._config.lists.find(list=>list.entity===entity&&list.store):undefined;
  },
  _groceryByDepartment(list){return this._prefs.grocerySort==='department'&&list.entity===entity&&Boolean(this._groceryList());},
  _groceryArranging(list){
   return Boolean(this._groceryArrange)&&list.entity===entity&&!this._groceryByDepartment(list)&&Boolean(this._hass?.states?.[entity]?.attributes.supported_features&canMove);
  },
  _groceryControls(list){
   if(list.entity!==entity)return '';
   const configured=this._groceryList(),byDepartment=this._groceryByDepartment(list);
   const modes=configured?`<div class="view-switch" role="group" aria-label="Sort by">${[['manual','Manual',!byDepartment],['department','By department',byDepartment]].map(([mode,label,active])=>button(label,'grocery-sort',active?'active':'',`data-mode="${mode}" aria-pressed="${active}"`)).join('')}</div>`:'';
   const arrange=!byDepartment&&this._hass?.states?.[entity]?.attributes.supported_features&canMove?button(this._groceryArrange?'Done':'Arrange','grocery-arrange','btn small',`aria-pressed="${Boolean(this._groceryArrange)}"`):'';
   return modes||arrange?`<div class="grocery-modes">${modes}${arrange}</div>`:'';
  },
  _groceryRows(list,items,render) {
   if(this._groceryByDepartment(list))
    return grocerySections(items,this._groceryList(),this._grocery).map(group=>`<section><h3 class="grocery-department">${esc(group.name)}</h3>${render(group.items)}</section>`).join('');
   if(!this._groceryArranging(list))return render(items);
   return items.map((item,index)=>{
    const move=(direction,arrow,disabled)=>button(arrow,'grocery-'+direction,'icon-btn small',`data-uid="${esc(item.uid)}" aria-label="Move ${esc(item.summary)} ${direction}" ${disabled?'disabled':''}`);
    return `<div class="grocery-arrange" data-grocery-uid="${esc(item.uid)}"><span class="grocery-handle" data-grocery-handle aria-hidden="true">≡</span><strong>${esc(item.summary)}</strong>${move('up','↑',!index)}${move('down','↓',index===items.length-1)}</div>`;
   }).join('');
  },
  // Optional fields in the existing Edit item dialog.
  _groceryFields(listEntity,item){
   this._groceryEdit=null;
   const list=this._groceryList();
   if(listEntity!==entity||!item||!list)return '';
   const saved=this._grocery[item.uid]||{};
   const stores=this._groceryStores?.length?this._groceryStores:[{name:list.store,label:list.store}];
   const shown={uid:item.uid,store:stores.some(s=>s.label===saved.store)?saved.store:'',department:list.departments.includes(saved.department)?saved.department:'',routeStore:list.store};
   this._groceryEdit=shown;
   const select=(label,name,values,value)=>`<label class="field">${label}<select name="${name}">${this._options([['','Not set'],...values.map(v=>Array.isArray(v)?v:[v,v])],value)}</select></label>`;
   return select('Store (optional)','grocery_store',stores.map(s=>[s.label,s.name]),shown.store)+select('Department (optional)','grocery_department',list.departments,shown.department);
  },
  async _saveGrocery(get){
   const shown=this._groceryEdit;if(!shown)return;
   const store=get('grocery_store');
   const department=store&&store!==shown.routeStore?'':get('grocery_department');
   // An untouched dialog must not clear a label this configuration does not list.
   if(store===shown.store&&department===shown.department)return;
   await this._hass.callWS({type:prefix+'/set',entity_id:entity,uid:shown.uid,store:store||null,department:department||null});
  },
  async _groceryClick(action,el){
   if(action==='grocery-sort'){this._prefs.grocerySort=el.dataset.mode;this._groceryArrange=false;this._savePrefs();this._renderMain();return;}
   if(action==='grocery-arrange'){this._groceryArrange=!this._groceryArrange;this._renderMain();return;}
   const after=action==='grocery-down',uid=el.dataset.uid;
   const pending=(this._tasks[entity]||[]).filter(i=>i.status!=='completed');
   const index=pending.findIndex(i=>i.uid===uid),target=pending[index+(after?1:-1)];
   if(index<0||!target)return;
   const saved=this._groceryMove(uid,target.uid,after);
   // Keep the keyboard on the item that moved; at either end, its other arrow.
   const arrows=[...this.shadowRoot.querySelectorAll('.grocery-arrange button')].filter(b=>b.dataset.uid===uid&&!b.disabled);
   (arrows.find(b=>b.dataset.action===action)||arrows[0])?.focus();
   await saved;
  },
  // Home Assistant's own reorder: place uid after previous_uid, or first when there is none.
  async _groceryMove(uid,target,after){
   const items=this._tasks[entity]||[],moved=items.find(i=>i.uid===uid),order=items.filter(i=>i.uid!==uid);
   const at=order.findIndex(i=>i.uid===target)+(after?1:0);
   if(!moved||uid===target||!order.some(i=>i.uid===target))return;
   const previous=order[at-1]?.uid;
   order.splice(at,0,moved);
   this._tasks[entity]=order;this._renderMain();
   try{
    if(this._hass.connected===false)throw new Error('Home Assistant is offline.');
    await this._hass.callWS({type:'todo/item/move',entity_id:entity,uid,...(previous?{previous_uid:previous}:{})});
   }catch(error){
    if(this._tasks[entity]===order)this._tasks[entity]=items;
    this._renderMain();this._toast('Could not save the order: '+(error.message||'Connection unavailable'));
   }
  },
  _groceryDragStart(event){
   const handle=event.target.closest?.('[data-grocery-handle]');
   if(!handle||this._groceryDrag||event.button>0)return;
   const row=handle.closest('[data-grocery-uid]');event.preventDefault();
   let scroller=row;
   while(scroller&&!(scroller.scrollHeight>scroller.clientHeight&&/auto|scroll/.test(getComputedStyle(scroller).overflowY)))scroller=scroller.parentElement||scroller.getRootNode().host;
   const drag={row,pointer:event.pointerId,y:event.clientY,moved:false,stale:false};
   const move=e=>{if(e.pointerId!==drag.pointer)return;drag.y=e.clientY;this._groceryDragOver();};
   const up=e=>{if(e.pointerId===drag.pointer)this._groceryDragEnd(e.type==='pointerup');};
   // Scroll the list while the item is held near its top or bottom edge.
   const scroll=()=>{
    const box=scroller?.getBoundingClientRect()||{top:0,bottom:window.innerHeight},edge=64;
    const step=drag.y<Math.max(box.top,0)+edge?-10:drag.y>Math.min(box.bottom,window.innerHeight)-edge?10:0;
    if(step){(scroller||document.scrollingElement).scrollTop+=step;this._groceryDragOver();}
    drag.frame=requestAnimationFrame(scroll);
   };
   drag.stop=()=>{cancelAnimationFrame(drag.frame);window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);};
   window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
   this._groceryDrag=drag;row.classList.add('dragging');drag.frame=requestAnimationFrame(scroll);
  },
  // Move the neighbours past the dragged row: detaching the touched row would end the touch.
  _groceryDragOver(){
   const drag=this._groceryDrag;if(!drag)return;
   const middle=el=>{const box=el.getBoundingClientRect();return box.top+box.height/2;};
   let other;
   while((other=drag.row.previousElementSibling)?.dataset.groceryUid&&drag.y<middle(other)){drag.row.after(other);drag.moved=true;}
   while((other=drag.row.nextElementSibling)?.dataset.groceryUid&&drag.y>middle(other)){drag.row.before(other);drag.moved=true;}
  },
  _groceryDragEnd(commit){
   const drag=this._groceryDrag;if(!drag)return;
   drag.stop();this._groceryDrag=null;drag.row.classList.remove('dragging');
   // The rows were moved in place, so the next redraw must not be skipped as unchanged.
   const main=drag.moved&&this.shadowRoot.querySelector('.main');if(main)main._lastHTML=undefined;
   const above=drag.row.previousElementSibling?.dataset.groceryUid,below=drag.row.nextElementSibling?.dataset.groceryUid;
   if(commit&&drag.moved&&drag.row.isConnected&&(above||below))void this._groceryMove(drag.row.dataset.groceryUid,above||below,Boolean(above));
   // Redraw to undo an abandoned drag, or to show updates that arrived while dragging.
   else if((drag.moved||drag.stale)&&this._started)this._renderMain();
  },
 };
}
