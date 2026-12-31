// Only active while the recording surface is mounted and visible. Capture
// at the QAM owner document, before Steam's selected menu button sees input.
export type EdgeHandler = (event: CustomEvent<{button:number;is_repeat?:boolean}>, down:boolean)=>void;
const EDGES = ["vgp_onbuttondown","vgp_onbuttonup"];
const ACTIONS = ["vgp_ondirection","vgp_onactivate","vgp_oncancel","vgp_onok","vgp_onsecondary","vgp_onoptions","vgp_onmenu"];
const NAV_KEYS = new Set(["Enter"," ","Escape","Backspace","Tab","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","GamepadA","GamepadB","GamepadX","GamepadY"]);
const SYSTEM = new Set([27,28]); // Steam / Quick Access remain escape routes.

export function consumeNavigation(event: Event){
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

export function installRecordGuard(doc: Document, surface: HTMLElement, edge: EdgeHandler, recover:()=>void){
  const target = doc.defaultView ?? doc;
  const active = ()=>surface.isConnected && !doc.hidden && surface.getClientRects().length>0;
  const gamepad = (event: Event)=>{
    if(!active())return;
    const e=event as Parameters<EdgeHandler>[0];
    if(SYSTEM.has(e.detail?.button))return;
    consumeNavigation(e);
    if(EDGES.includes(e.type))edge(e,e.type===EDGES[0]);
    recover();
  };
  const key = (event: Event)=>{
    if(active()&&NAV_KEYS.has((event as KeyboardEvent).key)){consumeNavigation(event);recover();}
  };
  const click = (event: Event)=>{
    // Controller activation can also synthesize a click on the header Back
    // button. Real touch/pointer actions (including stop/save) are allowed.
    if(active()&&(event as MouseEvent).detail===0){consumeNavigation(event);recover();}
  };
  const blur = ()=>{if(active())recover();};
  const options = {capture:true,passive:false};
  for(const name of [...EDGES,...ACTIONS])target.addEventListener(name,gamepad,options);
  for(const name of ["keydown","keyup"])target.addEventListener(name,key,options);
  target.addEventListener("click",click,options);
  surface.addEventListener("vgp_onblur",blur);
  return ()=>{
    for(const name of [...EDGES,...ACTIONS])target.removeEventListener(name,gamepad,options);
    for(const name of ["keydown","keyup"])target.removeEventListener(name,key,options);
    target.removeEventListener("click",click,options);
    surface.removeEventListener("vgp_onblur",blur);
  };
}

// Steam's navigation focus is separate from DOM focus. Match only our own
// recorder element; never move focus to unrelated menu nodes.
export function findRecordNode(trees:unknown, surface:HTMLElement): any {
  if(!Array.isArray(trees))return undefined;
  const seen=new Set<unknown>();
  const queue=trees.map(t=>t?.Root??t?.m_Root).filter(Boolean);
  for(let i=0;i<queue.length&&i<10000;i++){
    const n=queue[i];
    if(!n||seen.has(n))continue;
    seen.add(n);
    if((n.Element??n.m_element)===surface&&typeof n.BTakeFocus==="function")return n;
    const children=n.Children??n.m_rgChildren??n.m_Children;
    if(Array.isArray(children))queue.push(...children);
  }
  return undefined;
}
