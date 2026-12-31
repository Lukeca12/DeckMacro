import { test } from "node:test";
import assert from "node:assert/strict";
import { uniformTiming, duration, hasOverlap } from "./src/timing.ts";
const step=(action,delay,button="A")=>({action,delay,button});

test("sequential recorded down/up at 50/50 ms",()=>{
  const original=[step("down",100),step("up",500),step("down",1000,"B"),step("up",321,"B")];
  const result=uniformTiming(original,50,50);
  assert.deepEqual(result.map(s=>s.delay),[0,50,50,50]);
  assert.deepEqual(result.map(({button,action})=>({button,action})),original.map(({button,action})=>({button,action})));
  assert.equal(original[1].delay,500);
});
test("different hold/release interval",()=>{
  assert.deepEqual(uniformTiming([step("down",0),step("up",1),step("down",1),step("up",1)],75,25).map(s=>s.delay),[0,75,25,75]);
});
test("tap uses hold and post-release",()=>{
  const steps=[{...step("tap",40),hold:30},step("tap",100,"B"),step("down",10),step("up",10)];
  const r=uniformTiming(steps,50,20);
  assert.deepEqual(r.map(s=>s.delay),[0,20,20,50]);assert.equal(r[0].hold,50);assert.equal(r[1].hold,50);
});
test("explicit waits stay unchanged",()=>{
  const r=uniformTiming([step("wait",500),step("down",20),step("up",90),step("wait",700),step("down",99)],50,60);
  assert.deepEqual(r.map(s=>s.delay),[500,0,50,700,60]);
});
test("overlap retains key order",()=>{
  const seq=[step("down",0,"A"),step("down",0,"B"),step("up",10,"A"),step("up",0,"B")];
  const r=uniformTiming(seq,50,25);
  assert.equal(hasOverlap(seq),true);assert.equal(hasOverlap(r),true);
  assert.deepEqual(r.map(s=>s.button),["A","B","A","B"]);
  assert.equal(hasOverlap([step("down",0),step("up",1)]),false);
});
test("repeat application idempotent",()=>{
  const seq=[step("down",0),step("up",1),{...step("tap",20),hold:80}];
  const once=uniformTiming(seq,50,50);
  assert.deepEqual(uniformTiming(once,50,50),once);
  assert.equal(duration(once),150);
});
test("validate ranges and macro length",()=>{
  for(const [a,b] of [[0,50],[50,-1],[50,1.3],[600001,50]])assert.throws(()=>uniformTiming([],a,b));
  assert.throws(()=>uniformTiming(Array.from({length:10},()=>step("tap",0)),600000,0));
});
test("zero release gap, empty input",()=>{
  assert.deepEqual(uniformTiming([],50,0),[]);
  assert.deepEqual(uniformTiming([step("up",100),step("down",100)],50,0).map(s=>s.delay),[0,0]);
});
