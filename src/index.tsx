import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ButtonItem, DropdownItem, PanelSection, PanelSectionRow, TextField, Navigation, Focusable, GamepadEvent, getGamepadNavigationTrees } from "@decky/ui";
import { callable, definePlugin, toaster, useQuickAccessVisible } from "@decky/api";
import { VERSION, LATEST_URL, UpdateInfo, canInstallUpdate, requestUpdate } from "./updater";

import { type Step, duration, uniformTiming, hasOverlap } from "./timing";
import { consumeNavigation, installRecordGuard, findRecordNode } from "./recordGuard";
import { EDITOR_BUTTONS, EDITOR_ACTIONS, type EditorPicker, selectEditorOption } from "./editorSelection";
type Macro = { id?: string; name: string; steps: Step[] };
type BackKey = "L4" | "L5" | "R4" | "R5" | "Y1" | "Y2";
type TriggerMode = "once" | "toggle" | "hold";
type BackBinding = { macroId: string; repeats: number; gap: number; mode?: TriggerMode };
const MODES: Record<TriggerMode,string> = {once:"按一下 · 执行一次",toggle:"按一下 · 循环，再按停止",hold:"按住 · 循环，松开停止"};
const modeOf = (b:BackBinding):TriggerMode => b.mode??(b.repeats===0?"toggle":"once");
type BackBindings = Partial<Record<BackKey,BackBinding>>;
const DECK_KEYS: BackKey[] = ["L4","L5","R4","R5"];
const LEGION_KEYS: BackKey[] = ["Y1","Y2"];
const blankBinding = ():BackBinding => ({macroId:"",repeats:1,gap:250,mode:"once"});
type State = {
  mode: "idle" | "countdown" | "recording" | "armed" | "playing";
  error: string; recordedId: string | null; countdown: number; recordCount: number; recordSteps: Step[]; recordHeld: string[]; recordElapsed: number;
  progress: number; source: string; armedTrigger: string;
  backArmed: boolean; backPlaying: string; backLastKey?: string; backBindings: BackBindings;
  outputMode?: "merged"|"virtual"; outputTarget?: string; outputLabel?: string;
  catalogRevision: string; macros: (Macro & { id: string })[];
};
type Device = { id: string; name: string; available?: boolean };
type Diagnostics = { native:string; paths:string[]; evdev:string[]; root:boolean; uid:number; hidNodes:string[]; eventNodes:string[]; uinput:boolean };
type Result<T = unknown> = { ok: boolean; data?: T; error?: string };

type RemoteState = Omit<State, "macros"> & { macros: State["macros"] | null };
const checkUpdateCall = callable<[],Result<UpdateInfo>>("check_update");
const stateCall = callable<[string], RemoteState>("state");
const devicesCall = callable<[], Device[]>("devices");
const diagnosticsCall = callable<[], Result<Diagnostics>>("input_diagnostics");
const saveCall = callable<[Macro], Result<Macro & {id: string}>>("save_macro");
const deleteCall = callable<[string], Result>("delete_macro");
type UIEdge = {button:string;down:boolean;stamp:number};
const uiEventsCall = callable<[UIEdge[]], Result>("ui_record_events");
const cancelRecordCall = callable<[], Result>("cancel_record");
const recordCall = callable<[string, number], Result>("start_record");
const armCall = callable<[string, string, string, number, number], Result>("arm_macro");
const saveBackCall = callable<[BackBindings],Result<BackBindings>>("save_back_bindings");
const armBackCall = callable<[BackBindings],Result>("arm_back");
const playCall = callable<[string, string, number, number], Result>("play_macro");
const stopCall = callable<[], Result>("stop");
const outputDevicesCall = callable<[], Device[]>("output_devices");
const setOutputCall = callable<[string,string], Result>("set_output");

const BTN = EDITOR_BUTTONS;
const TRIG = ["L1+R1","View+Menu","L1+Y","R1+X","L3+Y"];
const DISPLAY: Record<string,string> = {Up:"↑",Down:"↓",Left:"←",Right:"→",View:"View",Menu:"Menu"};
const btnLabel = (b:string) => DISPLAY[b] || b;
const blank = (): Step => ({button:"A", action:"tap", delay:100,hold:80});
const stepsLabel = (s: Step) => s.action === "wait" ? "等待" :
  `${btnLabel(s.button)} ${s.action === "tap" ? `触发 · 按住 ${s.hold??80} ms` : s.action === "down" ? "按下" : "松开"}`;
const option = (v:string|number, label?:string) => ({data:v,label:label ?? String(v)});
const toast = (body:string) => toaster.toast({title:"DeckMacro",body});
const block = {padding:"9px 10px",borderRadius:7,background:"#172331",color:"#dfe8f1"};
const subtle = {color:"#b6c4d1",fontSize:12,lineHeight:1.5};
const pill = {fontSize:11,color:"#9bd2ff",textTransform:"uppercase" as const,letterSpacing:0.8};
const num = (x:string) => /^\d+$/.test(x) ? Number(x) : NaN;

function Row({children}:{children:React.ReactNode}) {return <PanelSectionRow>{children}</PanelSectionRow>;}
function Action({children,onClick,disabled=false}:{children:React.ReactNode;onClick:()=>void;disabled?:boolean}) {
  return <Row><ButtonItem layout="below" onClick={onClick} disabled={disabled}>{children}</ButtonItem></Row>;
}
function MenuLink({title,subtitle,onClick,disabled=false}:{title:string;subtitle?:string;onClick:()=>void;disabled?:boolean}) {
  return <Row><ButtonItem layout="below" onClick={onClick} disabled={disabled}>
    <div style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",padding:"2px 0"}}>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:15,fontWeight:600,overflowWrap:"anywhere"}}>{title}</div>
        {subtitle&&<div style={{...subtle,marginTop:3}}>{subtitle}</div>}
      </div><span aria-hidden="true" style={{fontSize:22,opacity:0.7}}>›</span>
    </div>
  </ButtonItem></Row>;
}
function Back({onClick,label="返回首页"}:{onClick:()=>void;label?:string}) {
  return <PanelSection><Action onClick={onClick}>‹ {label}</Action></PanelSection>;
}
function NumberEntry({label,value,set,max,min=0,disabled=false}:{label:string;value:number;set:(n:number)=>void;max:number;min?:number;disabled?:boolean}) {
  const [raw,setRaw] = useState(String(value));
  useEffect(()=>setRaw(String(value)),[value]);
  const invalid = !Number.isInteger(num(raw)) || num(raw)>max || num(raw)<min;
  return <Row><TextField label={label} value={raw} disabled={disabled}
    mustBeNumeric onChange={e=>{const v=e.currentTarget.value;setRaw(v);const n=num(v);if(Number.isInteger(n)&&n>=min&&n<=max)set(n);}}
    onBlur={()=>setRaw(String(value))}
    description={invalid ? `请输入 ${min}–${max}；无效值不会保存` : undefined}/></Row>;
}

function Editor({macro,onBack,onSaved}:{macro:Macro;onBack:()=>void;onSaved:(id:string)=>void}) {
  const [draft,setDraft]=useState<Macro>(()=>({...macro,steps:macro.steps.map(s=>({...s}))}));
  const [selected,setSelected]=useState(0);
  const [stepOpen,setStepOpen]=useState(false);
  const [picker,setPicker]=useState<EditorPicker>(null);
  const [timingOpen,setTimingOpen]=useState(false);
  const [downMs,setDownMs]=useState(50);
  const [upMs,setUpMs]=useState(50);
  const [timingUndo,setTimingUndo]=useState<Step[]|null>(null);
  const [busy,setBusy]=useState(false);
  const [discard,setDiscard]=useState(false);
  const [error,setError]=useState("");
  const dirty=JSON.stringify(draft)!==JSON.stringify(macro);
  const current=draft.steps[selected];
  const pageSize=6;
  const page=Math.floor(selected/pageSize);
  const pages=Math.max(1,Math.ceil(draft.steps.length/pageSize));
  const update=(patch:Partial<Step>)=>{setTimingUndo(null);setDraft(d=>({...d,steps:d.steps.map((s,i)=>i===selected?{...s,...patch}:s)}));};
  const setSteps=(steps:Step[])=>{setTimingUndo(null);setDraft(d=>({...d,steps}));};
  function insert(where:"before"|"after",s:Step) {
    const at=draft.steps.length===0?0:selected+(where==="after"?1:0);
    const next=[...draft.steps]; next.splice(at,0,s);setSteps(next);setSelected(at);setStepOpen(true);
  }
  function swap(to:number){
    if(to<0||to>=draft.steps.length)return;
    const next=[...draft.steps]; [next[selected],next[to]]=[next[to],next[selected]];
    setSteps(next);setSelected(to);
  }
  function remove(){
    const next=draft.steps.filter((_,i)=>i!==selected);
    setSteps(next);setSelected(Math.max(0,Math.min(selected,next.length-1)));setStepOpen(false);
  }
  async function save(){
    setBusy(true);setError("");
    try {
      const r=await saveCall(draft);
      if(!r.ok||!r.data?.id) throw new Error(r.error||"保存失败");
      toast("宏已保存");onSaved(r.data.id);
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  let timingPreview:Step[]|null=null;
  let timingError="";
  if(timingOpen){
    try{timingPreview=uniformTiming(draft.steps,downMs,upMs);}
    catch(e){timingError=String(e);}
  }
  if(timingOpen)return <>
    <Back onClick={()=>setTimingOpen(false)} label="返回宏编辑器"/>
    <PanelSection title="统一延时">
      <Row><div style={block}>
        <div style={{fontWeight:600}}>按下 {downMs} ms → 松开 {upMs} ms → 下一键</div>
        <div style={subtle}>一次修改整个宏的按键间隔。首个按键立即执行，手动添加的等待保留。</div>
      </div></Row>
      <NumberEntry label="按下保持（毫秒）" value={downMs} set={setDownMs} min={1} max={600000}/>
      <NumberEntry label="松开后间隔（毫秒）" value={upMs} set={setUpMs} max={600000}/>
      <Row><div style={{fontWeight:600}}>常用预设</div></Row>
      {[30,50,100,200].map(ms=><Action key={ms} onClick={()=>{setDownMs(ms);setUpMs(ms);}}>{downMs===ms&&upMs===ms?"✓ ":""}{ms} / {ms} ms</Action>)}
      {hasOverlap(draft.steps)&&<Row><div style={{...subtle,color:"#ffd595"}}>包含组合键：保留原按下/松开顺序，按事件统一间隔；重叠期间单键的实际保持时间可能更长。</div></Row>}
      {timingError&&<Row><div style={{color:"#ffaaaa"}}>{timingError}</div></Row>}
      {timingPreview&&<Row><div style={block}>
        <div style={{fontWeight:600}}>总时长 {(duration(draft.steps)/1000).toFixed(3)} s → {(duration(timingPreview)/1000).toFixed(3)} s</div>
        <div style={subtle}>最后一次松开后的循环等待仍由循环间隔设置决定；应用后可继续逐步编辑。</div>
      </div></Row>}
      <Action disabled={!timingPreview||!draft.steps.some(s=>s.action!=="wait")} onClick={()=>{if(!timingPreview)return;setSteps(timingPreview);setTimingUndo(draft.steps);setTimingOpen(false);}}>应用到整个宏</Action>
    </PanelSection>
  </>;
  const held=new Set<string>();
  for(const s of draft.steps){if(s.action==="down")held.add(s.button);else if(s.action==="up")held.delete(s.button);}
  function choose(value:string){
    if(!picker||!current)return;
    try{
      setSteps(selectEditorOption(draft.steps,selected,picker,value));
      setPicker(null);
    }catch(e){setError(String(e));}
  }
  if(stepOpen&&current&&picker)return <>
    <Back onClick={()=>setPicker(null)} label={`返回步骤 ${selected+1}`}/>
    <PanelSection title={picker==="button"?"选择按键":"选择动作"}>
      <Row><div style={block}><div style={subtle}>步骤 {selected+1} / {draft.steps.length}</div><div>{stepsLabel(current)} · {current.delay} ms</div></div></Row>
      {picker==="button"?BTN.map(b=><Action key={b} onClick={()=>choose(b)}>{current.button===b?"✓ ":""}{btnLabel(b)}</Action>):
        EDITOR_ACTIONS.map(a=><Action key={a.value} onClick={()=>choose(a.value)}>{current.action===a.value?"✓ ":""}{a.label}</Action>)}
      {error&&<Row><div style={{color:"#ffaaaa"}}>{error}</div></Row>}
    </PanelSection>
  </>;
  if(stepOpen&&current)return <>
    <Back onClick={()=>setStepOpen(false)} label="返回时间线"/>
    <PanelSection title={`步骤 ${selected+1} / ${draft.steps.length}`}>
      <MenuLink title="动作" subtitle={EDITOR_ACTIONS.find(a=>a.value===current.action)?.label} disabled={busy} onClick={()=>{setError("");setPicker("action");}}/>
      {current.action!=="wait"&&<MenuLink title="按键" subtitle={btnLabel(current.button)} disabled={busy} onClick={()=>{setError("");setPicker("button");}}/>}
      <NumberEntry label="与上一步的间隔（毫秒）" value={current.delay} set={n=>update({delay:n})} max={600000}/>
      {current.action==="tap"&&<NumberEntry key={selected} label="按住时间（毫秒）" value={current.hold??80} set={n=>update({hold:n})} min={1} max={600000}/>}
      <Action onClick={()=>update({delay:Math.max(0,current.delay-100)})}>间隔 −100 ms</Action>
      <Action onClick={()=>update({delay:Math.min(600000,current.delay+100)})}>间隔 +100 ms</Action>
      <Action onClick={()=>setSelected(selected-1)} disabled={selected===0}>编辑上一步</Action>
      <Action onClick={()=>setSelected(selected+1)} disabled={selected===draft.steps.length-1}>编辑下一步</Action>
      {error&&<Row><div style={{color:"#ffaaaa"}}>{error}</div></Row>}
      <Action onClick={save} disabled={busy||!draft.name.trim()}>保存整个宏</Action>
      <Action onClick={()=>setStepOpen(false)}>返回时间线</Action>
    </PanelSection>
    <PanelSection title="步骤操作">
      <Action onClick={()=>update({delay:Math.max(0,current.delay-10)})}>延时 −10 ms</Action>
      <Action onClick={()=>update({delay:Math.min(600000,current.delay+10)})}>延时 +10 ms</Action>
      <Action onClick={()=>swap(selected-1)} disabled={selected===0}>向前移动一步</Action>
      <Action onClick={()=>swap(selected+1)} disabled={selected===draft.steps.length-1}>向后移动一步</Action>
      <Action onClick={()=>insert("before",blank())} disabled={draft.steps.length>=6000}>在前面插入动作</Action>
      <Action onClick={()=>insert("after",{...current})} disabled={draft.steps.length>=6000}>复制步骤</Action>
      <Action onClick={remove}>删除步骤</Action>
    </PanelSection>
  </>;
  return <>
    <PanelSection title="宏编辑器">
      <Row><div style={block}><div style={{fontSize:20,fontWeight:700}}>{draft.steps.length} 步 · {(duration(draft.steps)/1000).toFixed(3)} s</div>
       <div style={subtle}>{dirty||!macro.id?"尚未保存":"已保存"} · 延时指动作前等待时间；触发会自动按下再松开</div></div></Row>
      <Row><TextField label="宏名称" value={draft.name} onChange={e=>{const name=e.currentTarget.value;setDraft(d=>({...d,name}));}}/></Row>
      {held.size>0&&<Row><div style={{...subtle,color:"#ffd595"}}>末尾仍按住：{[...held].map(btnLabel).join("、")}。回放结束会自动松开。</div></Row>}
      {error&&<Row><div style={{color:"#ffaaaa"}}>{error}</div></Row>}
      <MenuLink title="统一延时" subtitle="批量设置按下保持和松开间隔" disabled={busy||!draft.steps.some(s=>s.action!=="wait")} onClick={()=>setTimingOpen(true)}/>
      {timingUndo&&<Action onClick={()=>{setSteps(timingUndo);setTimingUndo(null);setSelected(0);}}>撤销统一延时（恢复应用前时间线）</Action>}
      <Action onClick={save} disabled={busy||!draft.name.trim()||draft.steps.length>6000}>保存并返回</Action>
      <Action onClick={()=>dirty?setDiscard(true):onBack()} disabled={busy}>返回</Action>
      {discard&&<><Action onClick={onBack}>放弃未保存的修改</Action><Action onClick={()=>setDiscard(false)}>继续编辑</Action></>}
    </PanelSection>
    <PanelSection title={`动作时间线 · ${page+1}/${pages}`}>
      {!current&&<Row><div style={subtle}>空宏。可以插入一个按键或等待动作。</div></Row>}
      {draft.steps.slice(page*pageSize,(page+1)*pageSize).map((s,i)=>{
        const idx=page*pageSize+i;
        return <Row key={idx}><ButtonItem layout="below" onClick={()=>{setSelected(idx);setStepOpen(true);}}>
          <div style={{display:"flex",alignItems:"center",gap:8,textAlign:"left",width:"100%",color:idx===selected?"#a0d9ff":"white"}}>
            <div style={{width:28,fontSize:12}}>{idx===selected?"▶ ":""}{idx+1}</div>
            <div style={{flex:1,fontWeight:600}}>{stepsLabel(s)}</div><div style={{fontVariantNumeric:"tabular-nums",fontSize:12}}>{s.delay} ms</div>
          </div>
        </ButtonItem></Row>;
      })}
      {pages>1&&<><Action onClick={()=>setSelected(Math.max(0,(page-1)*pageSize))} disabled={page===0}>上一页</Action>
      <Action onClick={()=>setSelected(Math.min(draft.steps.length-1,(page+1)*pageSize))} disabled={page+1>=pages}>下一页</Action>
      <NumberEntry label="跳到步骤" value={selected+1} min={1} max={draft.steps.length} set={n=>setSelected(n-1)}/>
      <Action onClick={()=>setStepOpen(true)}>编辑第 {selected+1} 步</Action></>}
    </PanelSection>
    <PanelSection title="添加动作">
      <Action onClick={()=>{const next=[...draft.steps,blank()];setSteps(next);setSelected(next.length-1);setStepOpen(true);setPicker("button");}} disabled={draft.steps.length>=6000}>＋ 添加按键</Action>
      <Action onClick={()=>{const next=[...draft.steps,{button:"A",action:"wait" as const,delay:1000}];setSteps(next);setSelected(next.length-1);setStepOpen(true);}} disabled={draft.steps.length>=6000}>＋ 添加等待</Action>
    </PanelSection>
  </>;
}

const UI_BUTTONS:Record<number,string> = {1:"A",2:"B",3:"X",4:"Y",5:"L1",6:"R1",7:"L2",8:"R2",9:"Up",10:"Down",11:"Left",12:"Right",13:"View",14:"Menu",15:"L3",16:"R3"};
type Screen = "home" | "record" | "macros" | "macro" | "play" | "back" | "binding" | "pickMacro" | "settings" | "diagnostics" | "output" | "update";
function Content(){
  const quickAccessVisible=useQuickAccessVisible();
  const [screen,setScreen]=useState<Screen>("home");
  const [settingsParent,setSettingsParent]=useState<Screen>("home");
  const [macroPage,setMacroPage]=useState(0);
  const [updateInfo,setUpdateInfo]=useState<UpdateInfo|null>(null);
  const [status,setStatus]=useState<State|null>(null);
  const [devices,setDevices]=useState<Device[]>([]);
  const [outputDevices,setOutputDevices]=useState<Device[]>([]);
  const [diagnostics,setDiagnostics]=useState<Diagnostics|null>(null);
  const [device,setDevice]=useState("");
  const [selected,setSelected]=useState("");
  const [editor,setEditor]=useState<Macro|null>(null);
  const [trigger,setTrigger]=useState("L1+R1");
  const [bindings,setBindings]=useState<BackBindings>({});
  const [bindingKey,setBindingKey]=useState<BackKey>("L4");
  const [pickPage,setPickPage]=useState(0);
  const [bindingNotice,setBindingNotice]=useState("");
  const bindingsLoaded=useRef(false);
  const [repeats,setRepeats]=useState(1);
  const [gap,setGap]=useState(250);
  const [recordDelay,setRecordDelay]=useState(3);
  const [recordView,setRecordView]=useState(false);
  const [recordStarting,setRecordStarting]=useState(false);
  const recordSurface=useRef<HTMLDivElement|null>(null);
  const recordEdge=useRef<(event:GamepadEvent,down:boolean)=>void>(()=>{});
  const recoverRecordFocus=useRef<()=>void>(()=>{});
  const [cancelled,setCancelled]=useState(false);
  const pendingEdges=useRef<Promise<unknown>>(Promise.resolve());
  const localHeld=useRef(new Set<string>());
  const recordingRef=useRef(false);
  const statusRef=useRef<State|null>(null);
  const pollBusy=useRef(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [confirmDelete,setConfirmDelete]=useState(false);
  function go(next:Screen){setScreen(next);setError("");setConfirmDelete(false);}

  const lastRec=useRef<string|null>(null);
  const seenState=useRef(false);
  const catalog=useRef<{revision:string; macros:State["macros"]}>({revision:"",macros:[]});
  const requestVersion=useRef(0);
  const isMounted=useRef(true);

  async function refresh(){
    try{
      const request=++requestVersion.current;
      const remote=await stateCall(catalog.current.revision);
      if(!isMounted.current||request!==requestVersion.current)return;
      if(remote.macros)catalog.current={revision:remote.catalogRevision,macros:remote.macros};
      const s:State={...remote,macros:catalog.current.macros};
      setStatus(s);statusRef.current=s;
      if(!bindingsLoaded.current){
        setBindings(s.backBindings??{});
        bindingsLoaded.current=true;
      }else{
        // Macros may be deleted; never leave an invalid dropdown selection.
        setBindings(old=>Object.fromEntries(Object.entries(old).filter(([,b])=>s.macros.some(m=>m.id===b?.macroId))) as BackBindings);
      }
      if(s.recordedId&&s.recordedId!==lastRec.current&&s.macros.some(m=>m.id===s.recordedId)) {
        setSelected(s.recordedId);
        if(seenState.current)toast("录制宏已保存，可进入编辑器修改每一步");
      }
      if(s.recordedId)lastRec.current=s.recordedId;
      seenState.current=true;
      setSelected(prev=>s.macros.some(m=>m.id===prev)?prev:s.macros[0]?.id??"");
    }catch(e){if(isMounted.current)setError("后端连接失败："+String(e));}
  }
  async function scan(){
    try{
      const ds=await devicesCall();if(!isMounted.current)return;
      setDevices(ds);setDevice(prev=>ds.some(d=>d.id===prev)||prev==="steam-menu"?prev:"");
    }catch(e){if(isMounted.current)setError(String(e));}
  }
  async function scanOutputs(){
    try{setOutputDevices(await outputDevicesCall());}catch(e){setError("读取输出设备失败："+String(e));}
  }
  async function changeOutput(mode:"merged"|"virtual",target=""){
    await run(()=>setOutputCall(mode,target));
  }
  async function diagnose(){
    setBusy(true);setError("");
    try{
      const result=await diagnosticsCall();
      if(!result.ok||!result.data)throw new Error(result.error||"诊断失败");
      setDiagnostics(result.data);
      await scan();
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  useEffect(()=>{
    isMounted.current=true;void refresh();void scan();
    let last=0;
    const timer=window.setInterval(async()=>{
      const fast=recordingRef.current||statusRef.current?.mode==="recording"||statusRef.current?.mode==="countdown";
      if(pollBusy.current||(!fast&&Date.now()-last<1000))return;
      pollBusy.current=true;last=Date.now();try{await refresh();}finally{pollBusy.current=false;}
    },200);
    return ()=>{isMounted.current=false;window.clearInterval(timer);};
  },[]);
  async function run(fn:()=>Promise<Result>,close=false){
    setBusy(true);setError("");
    try{
      const r=await fn();
      if(!r.ok)throw new Error(r.error||"操作失败");
      await refresh();
      if(close)Navigation.CloseSideMenus();
    }catch(e){setError(String(e));toast(String(e));}finally{setBusy(false);}
  }
  const active=status?.mode??"idle";
  const idle=active==="idle";
  const macro=status?.macros.find(m=>m.id===selected);
  const isLegion=devices.some(d=>d.id==="native-legion"?d.available:/legion go s/i.test(d.name)) || diagnostics?.native.startsWith("Legion Go S") || device==="native-legion";
  const BACK_KEYS=isLegion?LEGION_KEYS:DECK_KEYS;
  const chosenBindingKey=bindingKey;
  const binding=bindings[chosenBindingKey]??blankBinding();
  const boundCount=BACK_KEYS.filter(k=>bindings[k]?.macroId).length;
  const cleanBindings=Object.fromEntries([...DECK_KEYS,...LEGION_KEYS].filter(k=>bindings[k]?.macroId).map(k=>[k,bindings[k]])) as BackBindings;
  const changeBinding=(key:BackKey,patch:Partial<BackBinding>)=>setBindings(old=>{
    const next={...(old[key]??blankBinding()),...patch};
    const out={...old};
    if(!next.macroId)delete out[key];else out[key]=next;
    return out;
  });
  async function saveBinding(enable=false){
    setBusy(true);setError("");setBindingNotice("");
    try{
      const r=await saveBackCall(cleanBindings);
      if(!r.ok||!r.data)throw new Error(r.error||"保存绑定失败");
      setBindings(r.data);
      setBindingNotice("绑定已保存");
      if(enable){
        const a=await armBackCall(r.data);
        if(!a.ok)throw new Error("绑定已保存，但启用失败："+(a.error||"未知错误"));
        setBindingNotice("背键已启用 · 可返回游戏测试");
      }
      await refresh();
    }catch(e){setError(String(e));await refresh();}
    finally{setBusy(false);}
  }
  const savedBoundCount=BACK_KEYS.filter(k=>status?.backBindings?.[k]?.macroId).length;
  const bindingsDirty=BACK_KEYS.some(k=>JSON.stringify(bindings[k]??null)!==JSON.stringify(status?.backBindings?.[k]??null));
  async function checkUpdate(){
    setBusy(true);setError("");setUpdateInfo(null);
    try{
      const result=await checkUpdateCall();
      if(!result.ok||!result.data)throw new Error(result.error||"检查更新失败");
      setUpdateInfo(result.data);
    }catch(e){setError(String(e));}
    finally{setBusy(false);}
  }
  async function installUpdate(){
    if(!updateInfo||!idle)return;
    setBusy(true);setError("");
    try{
      const fresh=await stateCall(catalog.current.revision);
      if(fresh.mode!=="idle")throw new Error("请先停止录制或回放");
      await requestUpdate(updateInfo);
      toast("请在 Decky 安装确认窗口中选择更新");
    }catch(e){setError(String(e));}
    finally{setBusy(false);}
  }
  const label={idle:"待机",countdown:"准备录制",recording:"录制中",armed:"快捷键已启用",playing:"回放中"}[active];
  async function startRecording(){
    setBusy(true);setError("");setCancelled(false);localHeld.current.clear();
    pendingEdges.current=Promise.resolve();
    setRecordStarting(true);setRecordView(true);recordingRef.current=true;
    try{
      const r=await recordCall(device,recordDelay);
      if(!r.ok)throw new Error(r.error||"开始录制失败");
      await refresh();
    }catch(e){recordingRef.current=false;setRecordView(false);setError(String(e));toast(String(e));}finally{setRecordStarting(false);setBusy(false);}
  }
  async function finishRecording(discard=false){
    setBusy(true);recordingRef.current=false;
    try{
      await pendingEdges.current;
      const r=await (discard?cancelRecordCall():stopCall());
      if(!r.ok)throw new Error(r.error||"停止失败");
      setCancelled(discard);
      await refresh();
    }catch(e){setError(String(e));}
    finally{setBusy(false);}
  }
  const recordActive=recordStarting||active==="countdown"||active==="recording";
  function capture(evt:GamepadEvent,down:boolean){
    if(evt.detail?.button===27||evt.detail?.button===28)return;
    consumeNavigation(evt);
    if(statusRef.current?.mode!=="recording"||!statusRef.current?.source.includes("Steam 菜单按键")||busy)return;
    const button=UI_BUTTONS[evt.detail?.button];
    if(!button||evt.detail?.is_repeat||localHeld.current.has(button)===down)return;
    if(down)localHeld.current.add(button);else localHeld.current.delete(button);
    const edge={button,down,stamp:performance.now()};
    pendingEdges.current=pendingEdges.current.then(async()=>{
      const r=await uiEventsCall([edge]);
      if(!r.ok)throw new Error(r.error||"输入上传失败");
    }).catch(e=>setError(String(e)));
  }
  recordEdge.current=capture;
  const consume=(e:Event)=>{
    const button=(e as GamepadEvent).detail?.button;
    if(button===27||button===28)return;
    consumeNavigation(e);recoverRecordFocus.current();
  };
  useLayoutEffect(()=>{
    const surface=recordSurface.current;
    if(!recordActive||!quickAccessVisible||!surface)return;
    const doc=surface.ownerDocument;
    const win=doc.defaultView;
    let stopped=false,frame:number|undefined,node:any;
    const recover=()=>{
      if(stopped||frame!==undefined||!win||doc.hidden||!surface.isConnected)return;
      frame=win.requestAnimationFrame(()=>{
        frame=undefined;
        if(stopped||doc.hidden||!surface.isConnected)return;
        try{
          // Prefer Steam's real focus tree over DOM .focus().
          node=node??findRecordNode(getGamepadNavigationTrees(),surface);
          if(node){
            if(!surface.classList.contains("gpfocus")&&!surface.classList.contains("Focus"))node.BTakeFocus();
          }else if(!surface.contains(doc.activeElement)){
            surface.focus({preventScroll:true});
          }
        }catch{/* Capture guard still protects navigation if a Steam API changed. */}
      });
    };
    recoverRecordFocus.current=recover;
    const cleanup=installRecordGuard(doc,surface,(e,down)=>recordEdge.current(e as GamepadEvent,down),recover);
    recover();
    return ()=>{
      stopped=true;cleanup();recoverRecordFocus.current=()=>{};
      if(frame!==undefined)win?.cancelAnimationFrame(frame);
    };
  },[recordActive,quickAccessVisible]);
  if(recordView||recordActive){
    const recSteps=status?.recordSteps??[];
    const count=status?.recordCount??0;
    const saved=status?.macros.find(m=>m.id===status?.recordedId);
    if(!recordActive&&recordingRef.current)recordingRef.current=false;
    return <>
      <PanelSection title="实时录制">
        <Row><div style={{...block,borderLeft:`3px solid ${recordActive?"#ff7075":"#6fe2bc"}`}}>
          <div style={{fontSize:19,fontWeight:700}}>{recordStarting?"正在连接手柄…":active==="countdown"?`准备中 · ${Math.ceil(status?.countdown??0)}s`:active==="recording"?"● 正在录制":cancelled?"已取消":saved?"录制已保存":"录制已结束"}</div>
          <div style={subtle}>{status?.source||"正在连接输入设备"}</div>
          <div style={{fontSize:20,marginTop:8,fontWeight:600}}>{count} 个动作 {active==="recording"&&` · ${((status?.recordElapsed??0)/1000).toFixed(1)}s`}</div>
        </div></Row>
        {(error||status?.error)&&<Row><div style={{color:"#ffaaaa"}}>{error||status?.error}</div></Row>}
        {recordActive?<Row><Focusable ref={recordSurface} preferredFocus tabIndex={0} onButtonDown={e=>{capture(e,true);recoverRecordFocus.current();}} onButtonUp={e=>{capture(e,false);recoverRecordFocus.current();}} onOKButton={consume} onCancelButton={consume} onSecondaryButton={consume} onOptionsButton={consume} onMenuButton={consume} onGamepadDirection={consume} onGamepadBlur={()=>recoverRecordFocus.current()} onActivate={consume} onCancel={consume} style={{width:"100%",...block}}>
          <div style={subtle}>按手柄任意支持的按键。使用触摸屏停止，或同时按 L3 + R3。录制期间手柄不会用于菜单导航。Steam / 快捷菜单键仍可退出。</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:5,margin:"12px 0"}}>
            {BTN.map(b=><div key={b} style={{padding:"7px 1px",textAlign:"center",borderRadius:5,fontWeight:600,background:status?.recordHeld?.includes(b)?"#4f9e79":"#293745",color:"white"}}>{btnLabel(b)}</div>)}
          </div>
          <div style={subtle}>{count===0?"等待第一次按键…":"最近录制的动作（最多 40 条）"}</div>
          <div style={{maxHeight:240,overflowY:"auto",marginTop:6}}>
            {recSteps.slice().reverse().map((s,i)=><div key={count-i} style={{display:"flex",justifyContent:"space-between",padding:"5px 0",borderBottom:"1px solid #344657",fontSize:13}}><span>{count-i}. {stepsLabel(s)}</span><span>{s.delay}ms</span></div>)}
          </div>
          <div style={{display:"flex",gap:6,marginTop:12}}>
            <div role="button" aria-disabled={busy} onPointerUp={()=>{if(!busy)void finishRecording(false);}} style={{flex:1,padding:"11px 4px",background:"#397aa2",color:"white",border:0,borderRadius:6}}>停止并保存</div>
            <div role="button" aria-disabled={busy} onPointerUp={()=>{if(!busy)void finishRecording(true);}} style={{flex:1,padding:"11px 4px",background:"#394857",color:"white",border:0,borderRadius:6}}>取消录制</div>
          </div>
        </Focusable></Row>:<>
          {recSteps.slice().reverse().map((s,i)=><Row key={count-i}><div style={{...block,display:"flex",justifyContent:"space-between",width:"100%"}}><span>{count-i}. {stepsLabel(s)}</span><span>{s.delay} ms</span></div></Row>)}
          {saved&&<Action onClick={()=>{setRecordView(false);setSelected(saved.id);go("macro");setEditor(saved);}}>编辑录制结果 / 修改延时</Action>}
          <Action onClick={()=>{setRecordView(false);go("macros");}}>返回宏列表</Action>
        </>}
      </PanelSection>
    </>;
  }
  if(editor)return <Editor macro={editor} onBack={()=>setEditor(null)} onSaved={id=>{setEditor(null);setSelected(id);go("macro");void refresh();}}/>;
  const inputOptions=[option("","自动选择（优先原生 HID）"),option("native-legion","Legion Go S 原生 HID"),option("native-deck","Steam Deck 原生 HID"),option("steam-menu","Steam 菜单按键（备用录制）"),...devices.filter(d=>!d.id.startsWith("native-")).map(d=>option(d.id,`${d.name} (${d.id.split("/").pop()})`))];
  const inputName=inputOptions.find(o=>o.data===device)?.label??"自动选择";
  const allMacros=status?.macros??[];
  const catalogPages=Math.max(1,Math.ceil(allMacros.length/8));
  const page=Math.min(macroPage,catalogPages-1);
  const message=error||status?.error;
  const banner=<PanelSection>
    <Row><div style={{...block,display:"flex",alignItems:"center",justifyContent:"space-between",gap:10}}>
      <div><div style={{fontSize:16,fontWeight:700}}>{label}</div>
        <div style={subtle}>{isLegion?"Legion Go S":"手柄宏控制器"}{!idle&&status?.source?` · ${status.source}`:""}</div>
        {!idle&&status?.outputLabel&&<div style={subtle}>输出：{status.outputLabel}</div>}
        {active==="playing"&&<div style={subtle}>当前步骤 {status?.progress}</div>}
        {active==="armed"&&<div style={subtle}>{status?.backArmed?"背键已启用":status?.armedTrigger}</div>}
        {status?.backArmed&&<div style={subtle}>最近识别背键：{status.backLastKey||"等待输入"}{status.backPlaying?" · 正在运行 "+status.backPlaying:""}</div>}
      </div>
      <span style={{fontSize:11,color:idle?"#b6c4d1":"#6fe2bc"}}>{idle?"就绪":"运行中"}</span>
    </div></Row>
    {!idle&&<Action disabled={busy} onClick={()=>void run(()=>stopCall())}>停止 / 解除快捷键</Action>}
    {message&&<Row><div style={{fontSize:12,color:"#ffb6b6",overflowWrap:"anywhere"}}>{message}</div></Row>}
  </PanelSection>;
  const header=(back:Screen,label:string)=><Back onClick={()=>go(back)} label={label}/>;
  if(screen==="home")return <>
    {banner}
    <PanelSection>
      <MenuLink title="录制宏" subtitle="记录手柄按键和延时" onClick={()=>go("record")}/>
      <MenuLink title="我的宏" subtitle={`${allMacros.length} 个宏 · 编辑与运行`} onClick={()=>go("macros")}/>
      <MenuLink title="背键绑定" subtitle={`${savedBoundCount} / ${BACK_KEYS.length} 已绑定`} onClick={()=>go("back")}/>
      <MenuLink title="设置" subtitle="输入设备、诊断、软件更新" onClick={()=>{setSettingsParent("home");go("settings");}}/>
    </PanelSection>
  </>;
  if(screen==="record")return <>
    {header("home","首页")}{!idle&&banner}
    <PanelSection title="录制宏">
      <Row><div style={block}><div style={{fontWeight:600}}>{inputName}</div><div style={subtle}>{recordDelay} 秒倒计时 · 录制期间留在当前界面</div></div></Row>
      <Action disabled={!idle||busy||!status} onClick={()=>void startRecording()}>开始录制</Action>
      <MenuLink title="录制设置" subtitle="更换输入源或倒计时" onClick={()=>{setSettingsParent("record");go("settings");}}/>
      {idle&&message&&<Row><div style={{color:"#ffb6b6",fontSize:12}}>{message}</div></Row>}
    </PanelSection>
  </>;
  if(screen==="macros")return <>
    {header("home","首页")}{(!idle||message)&&banner}
    <PanelSection title={`我的宏（${allMacros.length}）`}>
      <Action disabled={!idle||busy||!status} onClick={()=>{go("macro");setEditor({name:"新宏",steps:[]});}}>＋ 新建宏</Action>
      {!allMacros.length&&<Row><div style={subtle}>还没有宏。可以新建或录制。</div></Row>}
      {!allMacros.length&&<Action onClick={()=>go("record")} disabled={!idle}>录制宏</Action>}
      {allMacros.slice(page*8,(page+1)*8).map(m=><MenuLink key={m.id} title={m.name} subtitle={`${m.steps.length} 步 · ${(duration(m.steps)/1000).toFixed(2)} s`} onClick={()=>{setSelected(m.id);go("macro");}}/>)}
      {catalogPages>1&&<><Row><div style={subtle}>第 {page+1} / {catalogPages} 页</div></Row>
        <Action disabled={page===0} onClick={()=>setMacroPage(page-1)}>上一页</Action>
        <Action disabled={page+1===catalogPages} onClick={()=>setMacroPage(page+1)}>下一页</Action></>}
    </PanelSection>
  </>;
  if(screen==="macro")return <>
    {header("macros","我的宏")}{(!idle||message)&&banner}
    <PanelSection title={macro?.name??"宏详情"}>
      {macro?<><Row><div style={block}>
        <div style={{fontSize:17,fontWeight:700}}>{macro.steps.length} 步 · {(duration(macro.steps)/1000).toFixed(3)} s</div>
        {macro.steps.slice(0,3).map((s,i)=><div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:12,marginTop:5}}><span>{stepsLabel(s)}</span><span>{s.delay} ms</span></div>)}
        {macro.steps.length>3&&<div style={subtle}>还有 {macro.steps.length-3} 步</div>}
      </div></Row>
      <MenuLink title="编辑按键与延时" subtitle="逐步修改动作、按住时间与间隔" disabled={!idle||busy} onClick={()=>setEditor(macro)}/>
      <MenuLink title="运行与触发" subtitle="直接回放、组合键、循环" disabled={!macro.steps.length} onClick={()=>go("play")}/>
      <Action disabled={!idle||busy} onClick={()=>setEditor({name:macro.name+" 副本",steps:macro.steps})}>复制宏</Action>
      <Action disabled={!idle||busy} onClick={()=>setConfirmDelete(true)}>删除宏</Action>
      {confirmDelete&&<><Action disabled={busy||!idle} onClick={async()=>{setConfirmDelete(false);setBusy(true);try{const r=await deleteCall(macro.id);if(!r.ok)throw new Error(r.error||"删除失败");await refresh();go("macros");}catch(e){setError(String(e));}finally{setBusy(false);}}}>确认删除「{macro.name}」</Action><Action onClick={()=>setConfirmDelete(false)}>取消删除</Action></>}
      </>:<Row><div style={subtle}>未选择宏，请返回宏列表。</div></Row>}
    </PanelSection>
  </>;
  if(screen==="play")return <>
    {header("macro","宏详情")}{(!idle||message)&&banner}
    <PanelSection title="运行与触发">
      <Row><div style={block}>{macro?.name??"未选择宏"}</div></Row>
      <NumberEntry label="循环次数（0 = 无限）" value={repeats} set={setRepeats} max={100} disabled={!idle}/>
      <NumberEntry label="循环间隔（毫秒）" value={gap} set={setGap} max={60000} disabled={!idle}/>
      <Action disabled={!idle||!macro?.steps.length||busy} onClick={()=>void run(()=>playCall(device==="steam-menu"?"":device,selected,repeats,gap),true)}>3 秒后直接回放</Action>
      <Row><DropdownItem label="游戏内触发组合键" disabled={!idle} selectedOption={trigger} rgOptions={TRIG.map(t=>option(t))} onChange={x=>setTrigger(x.data)}/></Row>
      <Action disabled={!idle||!macro?.steps.length||busy||device==="steam-menu"} onClick={()=>void run(()=>armCall(device,selected,trigger,repeats,gap),true)}>启用快捷键</Action>
      <Row><div style={subtle}>L3 + R3 停止或解除。找不到实体输入时，仅允许自动模式下最多 60 秒的有限直接回放。</div></Row>
    </PanelSection>
  </>;
  if(screen==="back")return <>
    {header("home","首页")}{(!idle||message)&&banner}
    <PanelSection title={isLegion?"Legion Go S 背键":"Steam Deck 背键"}>
      {BACK_KEYS.map(k=>{
        const b=bindings[k],m=allMacros.find(x=>x.id===b?.macroId);
        return <MenuLink key={k} title={k} subtitle={m?`${m.name} · ${b?MODES[modeOf(b)]:""}`:"未绑定"} disabled={!idle||busy||!status} onClick={()=>{setBindingKey(k);setBindingNotice("");go("binding");}}/>;
      })}
      {bindingsDirty&&<Row><div style={{...subtle,color:"#ffd595"}}>有未保存的绑定修改</div></Row>}
      <Action disabled={!idle||busy||!status||!bindingsDirty} onClick={()=>void saveBinding()}>保存绑定</Action>
      <Action disabled={!idle||busy||boundCount===0} onClick={()=>void saveBinding(true)}>保存并启用背键</Action>
      {bindingNotice&&<Row><div style={{color:"#6fe2bc"}}>{bindingNotice}</div></Row>}
      <Row><div style={subtle}>启用后自行返回游戏。L3 + R3 停止全部。重启后需重新启用。</div></Row>
    </PanelSection>
  </>;
  if(screen==="binding")return <>
    {header("back","背键绑定")}{(!idle||message)&&banner}
    <PanelSection title={`配置 ${chosenBindingKey}`}>
      <MenuLink title="关联宏" subtitle={allMacros.find(m=>m.id===binding.macroId)?.name??"未绑定 · 点击选择"} disabled={!idle||busy} onClick={()=>{setPickPage(0);go("pickMacro");}}/>
      {binding.macroId&&<>
        <Row><div style={{fontSize:15,fontWeight:600}}>触发方式</div></Row>
        {(Object.keys(MODES) as TriggerMode[]).map(mode=><Action key={mode} disabled={!idle||busy} onClick={()=>changeBinding(chosenBindingKey,{mode,repeats:mode==="once"?1:0})}>{modeOf(binding)===mode?"✓ ":""}{MODES[mode]}</Action>)}
        {modeOf(binding)!=="once"&&<NumberEntry label="每轮循环间隔（毫秒）" value={binding.gap} set={n=>changeBinding(chosenBindingKey,{gap:n})} max={60000} disabled={!idle||busy}/>}
      </>}
      {bindingNotice&&<Row><div style={{color:"#6fe2bc"}}>{bindingNotice}</div></Row>}
      <Action disabled={!idle||busy||!status} onClick={()=>void saveBinding()}>保存绑定</Action>
      <Action disabled={!idle||busy||!binding.macroId} onClick={()=>void saveBinding(true)}>保存并启用背键</Action>
      <Action onClick={()=>go("back")}>返回背键列表</Action>
    </PanelSection>
  </>;
  if(screen==="pickMacro"){
    const available=allMacros.filter(m=>m.steps.length>0);
    const pages=Math.max(1,Math.ceil(available.length/8));
    const p=Math.min(pickPage,pages-1);
    return <>
      {header("binding","配置背键")}
      <PanelSection title={`选择 ${chosenBindingKey} 的宏`}>
        <Action onClick={()=>{changeBinding(chosenBindingKey,{macroId:""});setBindingNotice("");go("binding");}}>不绑定</Action>
        {available.slice(p*8,(p+1)*8).map(m=><MenuLink key={m.id} title={(binding.macroId===m.id?"✓ ":"")+m.name} subtitle={`${m.steps.length} 步 · ${(duration(m.steps)/1000).toFixed(2)} s`} onClick={()=>{changeBinding(chosenBindingKey,{macroId:m.id});setBindingNotice("");go("binding");}}/>)}
        {!available.length&&<Row><div style={subtle}>请先录制或创建一个非空宏。</div></Row>}
        {pages>1&&<><Action disabled={p===0} onClick={()=>setPickPage(p-1)}>上一页</Action><Action disabled={p+1>=pages} onClick={()=>setPickPage(p+1)}>下一页</Action></>}
      </PanelSection>
    </>;
  }
  if(screen==="settings")return <>
    {header(settingsParent,settingsParent==="record"?"录制宏":"首页")}{(!idle||message)&&banner}
    <PanelSection title="输入与录制">
      <Row><DropdownItem label="输入手柄" disabled={!idle||busy} selectedOption={device} rgOptions={inputOptions} onChange={x=>setDevice(x.data)}/></Row>
      <Row><DropdownItem label="录制倒计时" disabled={!idle||busy} selectedOption={recordDelay} rgOptions={[3,5,10].map(n=>option(n,`${n} 秒`))} onChange={x=>setRecordDelay(x.data)}/></Row>
      <Action disabled={!idle||busy} onClick={()=>void scan()}>刷新输入设备</Action>
      <MenuLink title="宏输出方式" subtitle={status?.outputMode==="virtual"?"独立虚拟手柄（兼容）":"合并到游戏现有手柄"} onClick={()=>{go("output");void scanOutputs();}}/>
      <MenuLink title="设备诊断" subtitle="查看驱动、节点和权限" onClick={()=>go("diagnostics")}/>
    </PanelSection>
    <PanelSection title="软件">
      <MenuLink title="软件更新" subtitle={`当前版本 v${VERSION}`} onClick={()=>go("update")}/>
    </PanelSection>
  </>;
  if(screen==="output")return <>
    {header("settings","设置")}{(!idle||message)&&banner}
    <PanelSection title="宏输出方式">
      <Action disabled={!idle||busy||!status} onClick={()=>void changeOutput("merged")}>{status?.outputMode!=="virtual"?"✓ ":""}合并输出（优先）</Action>
      <Action disabled={!idle||busy||!status} onClick={()=>void changeOutput("virtual")}>{status?.outputMode==="virtual"?"✓ ":""}独立虚拟手柄（兼容）</Action>
      <Row><div style={subtle}>合并模式将宏写入 Steam Input 已有的游戏手柄，不创建第二个手柄。请先打开本地游戏，必要时启用 Steam Input。不同游戏的驱动和映射兼容性可能不同。</div></Row>
      {status?.outputMode!=="virtual"&&<>
        <Action disabled={!idle||busy} onClick={()=>void scanOutputs()}>刷新游戏输出设备</Action>
        <Action disabled={!idle||busy} onClick={()=>void changeOutput("merged","")}>{!status?.outputTarget?"✓ ":""}自动选择（仅一个候选）</Action>
        {outputDevices.map(d=><Action key={d.id} disabled={!idle||busy} onClick={()=>void changeOutput("merged",d.name)}>{status?.outputTarget===d.name?"✓ ":""}{d.name} · {d.id.split("/").pop()}</Action>)}
        {!outputDevices.length&&<Row><div style={subtle}>暂无可合并手柄。运行游戏后刷新；若仍找不到，可切换兼容模式。</div></Row>}
      </>}
    </PanelSection>
  </>;
  if(screen==="diagnostics")return <>
    {header("settings","设置")}{(!idle||message)&&banner}
    <PanelSection title="输入设备诊断">
      <Action disabled={!idle||busy} onClick={()=>void diagnose()}>{busy?"检查中…":"检查设备"}</Action>
      {diagnostics&&<Row><div style={{...block,overflowWrap:"anywhere"}}>
        <div style={{fontWeight:700}}>{diagnostics.native}</div>
        <div style={subtle}>HID 节点：{diagnostics.paths.join("、")||"未找到"}</div>
        <div style={subtle}>系统 HID：{diagnostics.hidNodes?.join("、")||"无"}</div>
        <div style={subtle}>系统 event：{diagnostics.eventNodes?.join("、")||"无"}</div>
        <div style={subtle}>evdev：{diagnostics.evdev.join("、")||"未找到"}</div>
        <div style={subtle}>Root：{diagnostics.root?"是":"否"}（UID {diagnostics.uid}） · /dev/uinput：{diagnostics.uinput?"存在":"不存在"}</div>
      </div></Row>}
    </PanelSection>
  </>;
  return <>
    {header("settings","设置")}{(!idle||message)&&banner}
    <PanelSection title="软件更新">
      <Row><div style={block}><div style={{fontSize:20,fontWeight:700}}>v{VERSION}</div>
        <div style={subtle}>{updateInfo?(updateInfo.available?`发现新版本 v${updateInfo.latest}`:"已是最新版本"):"当前安装版本"}</div>
      </div></Row>
      <Action disabled={busy||!idle} onClick={()=>void checkUpdate()}>{busy?"处理中…":"检查更新"}</Action>
      {updateInfo?.available&&<>
        <Action disabled={busy||!idle||!canInstallUpdate()} onClick={()=>void installUpdate()}>更新到 v{updateInfo.latest}</Action>
        <Row><div style={subtle}>Decky 将显示安装确认，并验证下载包的 SHA-256；确认后更新并重新加载插件。</div></Row>
      </>}
      {(!canInstallUpdate()||error)&&<Row><div style={{...subtle,overflowWrap:"anywhere"}}>如果插件内更新不可用，可在 Decky 中使用原安装地址：{LATEST_URL}</div></Row>}
    </PanelSection>
  </>;

}

export default definePlugin(()=>({
  name:"DeckMacro",
  titleView:<div style={{fontWeight:700,letterSpacing:0.3}}>DeckMacro</div>,
  icon:<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 8h14c2 0 3 2 3 4l1 4c.4 2-2 3-3 2l-4-3H8l-4 3c-1 1-3.4 0-3-2l1-4c0-2 1-4 3-4Z"/><path d="M7 10v5m-2.5-2.5h5M15 11h.01M18 14h.01M10 5h4"/>
  </svg>,
  content:<Content/>,
  onDismount(){void stopCall().catch(()=>{});}
}));
