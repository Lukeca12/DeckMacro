import { test } from "node:test";
import assert from "node:assert/strict";
import { selectEditorOption, EDITOR_BUTTONS, EDITOR_ACTIONS } from "./src/editorSelection.ts";
const step={button:"A",action:"tap",delay:50,hold:50};
test("select any supported gamepad button without mutating draft",()=>{
  for(const b of EDITOR_BUTTONS){
    const steps=[{...step},{...step,button:"X",delay:123}];
    const result=selectEditorOption(steps,1,"button",b);
    assert.deepEqual(result[1],{...steps[1],button:b});
    assert.equal(result[0],steps[0]);
    assert.equal(steps[1].button,"X");
  }
});
test("choose action preserves timing and sets tap hold when absent",()=>{
  const orig=[{button:"Y",action:"down",delay:30}];
  for(const a of EDITOR_ACTIONS){
    const r=selectEditorOption(orig,0,"action",a.value);
    assert.equal(r[0].action,a.value);
    assert.equal(r[0].delay,30);
    assert.equal(r[0].button,"Y");
    if(a.value==="tap")assert.equal(r[0].hold,80);
  }
});
test("select added step and then edit again without affecting other steps",()=>{
  const original=[{...step,button:"B"},{...step}];
  const chosen=selectEditorOption(original,1,"button","Y");
  const updated=selectEditorOption(chosen,1,"action","up");
  assert.deepEqual(updated[0],original[0]);
  assert.equal(updated[1].button,"Y");
  assert.equal(updated[1].delay,50);
  assert.equal(updated[1].action,"up");
});
test("invalid selection does not modify draft",()=>{
  for(const [idx,picker,value] of [[-1,"button","Y"],[1,"button","Y"],[0,"button","unknown"],[0,"action","unknown"]]){
    assert.throws(()=>selectEditorOption([step],idx,picker,value));
  }
  assert.equal(step.button,"A");
});
