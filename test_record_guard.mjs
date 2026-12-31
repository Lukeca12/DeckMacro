import { test } from "node:test";
import assert from "node:assert/strict";
import { installRecordGuard, findRecordNode } from "./src/recordGuard.ts";
function fixture(){
  const win=new EventTarget(), doc={defaultView:win,hidden:false};
  const surface=Object.assign(new EventTarget(),{isConnected:true,getClientRects:()=>[{}]});
  const edges=[], recovered=[];
  const clean=installRecordGuard(doc,surface,(e,down)=>edges.push([e.detail.button,down]),()=>recovered.push(true));
  const emit=(type,button)=>{const e=new CustomEvent(type,{cancelable:true,detail:{button}});win.dispatchEvent(e);return e;};
  return {win,doc,surface,edges,recovered,clean,emit};
}
test("all supported button edges are consumed and handed to the recorder",()=>{
  const f=fixture();
  // Includes A/B/X/Y, directions, shoulder, triggers, view/menu and sticks.
  for(let button=1;button<=26;button++){
    assert.equal(f.emit("vgp_onbuttondown",button).defaultPrevented,true);
    assert.equal(f.emit("vgp_onbuttonup",button).defaultPrevented,true);
  }
  assert.equal(f.edges.length,52);
  assert.deepEqual(f.edges.slice(0,2),[[1,true],[1,false]]);
  f.clean();
});
test("higher-level activation, cancellation and direction do not escape",()=>{
  const f=fixture();
  for(const type of ["vgp_ondirection","vgp_onactivate","vgp_oncancel","vgp_onoptions","vgp_onsecondary","vgp_onok","vgp_onmenu"])
    assert.equal(f.emit(type,4).defaultPrevented,true);
  assert.equal(f.edges.length,0);
  assert.equal(f.recovered.length,7);
  f.clean();
});
test("Steam and quick access buttons remain an escape route",()=>{
  const f=fixture();
  for(const b of [27,28]){
    assert.equal(f.emit("vgp_onbuttondown",b).defaultPrevented,false);
    assert.equal(f.emit("vgp_onbuttonup",b).defaultPrevented,false);
  }
  assert.equal(f.edges.length,0);f.clean();
});
test("synthetic clicks blocked, pointer clicks allowed",()=>{
  const f=fixture();
  for(const [detail,expected] of [[0,true],[1,false]]){
    const e=new Event("click",{cancelable:true});
    Object.defineProperty(e,"detail",{value:detail});
    f.win.dispatchEvent(e);assert.equal(e.defaultPrevented,expected);
  }
  f.clean();
});
test("hidden/unmounted surface and cleanup restore normal nav",()=>{
  const f=fixture();f.doc.hidden=true;
  assert.equal(f.emit("vgp_onbuttondown",4).defaultPrevented,false);
  f.doc.hidden=false;f.surface.isConnected=false;
  assert.equal(f.emit("vgp_onbuttondown",1).defaultPrevented,false);
  f.surface.isConnected=true;f.clean();
  assert.equal(f.emit("vgp_onbuttondown",1).defaultPrevented,false);
  assert.equal(f.edges.length,0);
});
test("blur requests focus recovery, find exact native recorder node",()=>{
  const f=fixture();f.surface.dispatchEvent(new Event("vgp_onblur"));
  assert.equal(f.recovered.length,1);
  const target={m_element:f.surface,BTakeFocus(){}};
  const root={m_rgChildren:[{m_element:{},BTakeFocus(){}},target]};
  assert.equal(findRecordNode([{m_Root:root}],f.surface),target);
  assert.equal(findRecordNode([{Root:root}],{}),undefined);
  f.clean();
});
