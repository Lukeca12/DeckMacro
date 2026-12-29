import { useEffect, useRef, useState } from "react";
import { ButtonItem, DropdownItem, PanelSection, PanelSectionRow, TextField, Navigation, Focusable, GamepadEvent } from "@decky/ui";
import { callable, definePlugin, toaster } from "@decky/api";

type Step = { button: string; action: "down" | "up" | "wait" | "tap"; delay: number; hold?: number };
type Macro = { id?: string; name: string; steps: Step[] };
type BackKey = "L4" | "L5" | "R4" | "R5" | "Y1" | "Y2";
type BackBinding = { macroId: string; repeats: number; gap: number };
type BackBindings = Partial<Record<BackKey,BackBinding>>;
const DECK_KEYS: BackKey[] = ["L4","L5","R4","R5"];
const LEGION_KEYS: BackKey[] = ["Y1","Y2"];
const blankBinding = ():BackBinding => ({macroId:"",repeats:1,gap:250});
type State = {
  mode: "idle" | "countdown" | "recording" | "armed" | "playing";
  error: string; recordedId: string | null; countdown: number; recordCount: number; recordSteps: Step[]; recordHeld: string[]; recordElapsed: number;
  progress: number; source: string; armedTrigger: string;
  backArmed: boolean; backPlaying: string; backBindings: BackBindings;
  catalogRevision: string; macros: (Macro & { id: string })[];
};
type Device = { id: string; name: string; available?: boolean };
type Diagnostics = { native:string; paths:string[]; evdev:string[]; root:boolean; uid:number; hidNodes:string[]; eventNodes:string[]; uinput:boolean };
type Result<T = unknown> = { ok: boolean; data?: T; error?: string };

type RemoteState = Omit<State, "macros"> & { macros: State["macros"] | null };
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

const BTN = ["A","B","X","Y","L1","R1","L2","R2","L3","R3","View","Menu","Up","Down","Left","Right"];
const TRIG = ["L1+R1","View+Menu","L1+Y","R1+X","L3+Y"];
const DISPLAY: Record<string,string> = {Up:"↑",Down:"↓",Left:"←",Right:"→",View:"View",Menu:"Menu"};
const btnLabel = (b:string) => DISPLAY[b] || b;
const duration = (s: Step[]) => s.reduce((n,x) => n+x.delay+(x.action==="tap"?(x.hold??80):0),0);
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
  const [busy,setBusy]=useState(false);
  const [discard,setDiscard]=useState(false);
  const [error,setError]=useState("");
  const dirty=JSON.stringify(draft)!==JSON.stringify(macro);
  const current=draft.steps[selected];
  const pageSize=6;
  const page=Math.floor(selected/pageSize);
  const pages=Math.max(1,Math.ceil(draft.steps.length/pageSize));
  const update=(patch:Partial<Step>)=>setDraft(d=>({...d,steps:d.steps.map((s,i)=>i===selected?{...s,...patch}:s)}));
  const setSteps=(steps:Step[])=>setDraft(d=>({...d,steps}));
  function insert(where:"before"|"after",s:Step) {
    const at=draft.steps.length===0?0:selected+(where==="after"?1:0);
    const next=[...draft.steps]; next.splice(at,0,s);setSteps(next);setSelected(at);
  }
  function swap(to:number){
    if(to<0||to>=draft.steps.length)return;
    const next=[...draft.steps]; [next[selected],next[to]]=[next[to],next[selected]];
    setSteps(next);setSelected(to);
  }
  function remove(){
    const next=draft.steps.filter((_,i)=>i!==selected);
    setSteps(next);setSelected(Math.max(0,Math.min(selected,next.length-1)));
  }
  async function save(){
    setBusy(true);setError("");
    try {
      const r=await saveCall(draft);
      if(!r.ok||!r.data?.id) throw new Error(r.error||"保存失败");
      toast("宏已保存");onSaved(r.data.id);
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const held=new Set<string>();
  for(const s of draft.steps){if(s.action==="down")held.add(s.button);else if(s.action==="up")held.delete(s.button);}
  return <>
    <PanelSection title="宏编辑器">
      <Row><div style={block}><div style={{fontSize:20,fontWeight:700}}>{draft.steps.length} 步 · {(duration(draft.steps)/1000).toFixed(3)} s</div>
       <div style={subtle}>{dirty||!macro.id?"尚未保存":"已保存"} · 延时指动作前等待时间；触发会自动按下再松开</div></div></Row>
      <Row><TextField label="宏名称" value={draft.name} onChange={e=>{const name=e.currentTarget.value;setDraft(d=>({...d,name}));}}/></Row>
      {held.size>0&&<Row><div style={{...subtle,color:"#ffd595"}}>末尾仍按住：{[...held].map(btnLabel).join("、")}。回放结束会自动松开。</div></Row>}
      {error&&<Row><div style={{color:"#ffaaaa"}}>{error}</div></Row>}
      <Action onClick={save} disabled={busy||!draft.name.trim()||draft.steps.length>6000}>保存并返回</Action>
      <Action onClick={()=>dirty?setDiscard(true):onBack()} disabled={busy}>返回</Action>
      {discard&&<><Action onClick={onBack}>放弃未保存的修改</Action><Action onClick={()=>setDiscard(false)}>继续编辑</Action></>}
    </PanelSection>
    <PanelSection title={`动作时间线 · ${page+1}/${pages}`}>
      {!current&&<Row><div style={subtle}>空宏。可以插入一个按键或等待动作。</div></Row>}
      {draft.steps.slice(page*pageSize,(page+1)*pageSize).map((s,i)=>{
        const idx=page*pageSize+i;
        return <Row key={idx}><ButtonItem layout="below" onClick={()=>setSelected(idx)}>
          <div style={{display:"flex",alignItems:"center",gap:8,textAlign:"left",width:"100%",color:idx===selected?"#a0d9ff":"white"}}>
            <div style={{width:28,fontSize:12}}>{idx===selected?"▶ ":""}{idx+1}</div>
            <div style={{flex:1,fontWeight:600}}>{stepsLabel(s)}</div><div style={{fontVariantNumeric:"tabular-nums",fontSize:12}}>{s.delay} ms</div>
          </div>
        </ButtonItem></Row>;
      })}
      {pages>1&&<><Action onClick={()=>setSelected(Math.max(0,(page-1)*pageSize))} disabled={page===0}>上一页</Action>
      <Action onClick={()=>setSelected(Math.min(draft.steps.length-1,(page+1)*pageSize))} disabled={page+1>=pages}>下一页</Action>
      <Row><DropdownItem label="跳到步骤" selectedOption={selected} rgOptions={draft.steps.map((s,i)=>option(i,`${i+1}. ${stepsLabel(s)} · ${s.delay} ms`))} onChange={x=>setSelected(x.data)}/></Row></>}
    </PanelSection>
    {current&&<PanelSection title={`编辑步骤 ${selected+1}`}>
      <Row><DropdownItem label="动作" selectedOption={current.action} rgOptions={[option("tap","触发（按下再松开）"),option("down","按下"),option("up","松开"),option("wait","仅等待")]} onChange={x=>update({action:x.data,...(x.data==="tap"?{hold:current.hold??80}:{})})}/></Row>
      {current.action!=="wait"&&<Row><DropdownItem label="按键" selectedOption={current.button} rgOptions={BTN.map(b=>option(b,btnLabel(b)))} onChange={x=>update({button:x.data})}/></Row>}
      <NumberEntry label="动作前延时（毫秒）" value={current.delay} set={n=>update({delay:n})} max={600000}/>
      {current.action==="tap"&&<NumberEntry key={selected} label="触发按住时间（毫秒）" value={current.hold??80} set={n=>update({hold:n})} min={1} max={600000}/>}
      <Action onClick={()=>update({delay:Math.max(0,current.delay-10)})}>延时 −10 ms</Action>
      <Action onClick={()=>update({delay:Math.min(600000,current.delay+10)})}>延时 +10 ms</Action>
      <Action onClick={()=>swap(selected-1)} disabled={selected===0}>向前移动一步</Action>
      <Action onClick={()=>swap(selected+1)} disabled={selected===draft.steps.length-1}>向后移动一步</Action>
      <Action onClick={()=>insert("after",{...current})} disabled={draft.steps.length>=6000}>复制当前步骤</Action>
      <Action onClick={remove}>删除当前步骤</Action>
    </PanelSection>}
    <PanelSection title="插入动作">
      <Action onClick={()=>insert("before",blank())} disabled={draft.steps.length>=6000}>在当前步骤前插入</Action>
      <Action onClick={()=>insert("after",blank())} disabled={draft.steps.length>=6000}>在当前步骤后插入</Action>
      <Action onClick={()=>insert("after",{button:current?.button??"A",action:"tap",delay:100,hold:80})} disabled={draft.steps.length>=6000}>添加触发（按下再松开）</Action>
      <Action onClick={()=>insert("after",{button:"A",action:"wait",delay:1000})} disabled={draft.steps.length>=6000}>插入等待 1000 ms</Action>
    </PanelSection>
  </>;
}

const UI_BUTTONS:Record<number,string> = {1:"A",2:"B",3:"X",4:"Y",5:"L1",6:"R1",7:"L2",8:"R2",9:"Up",10:"Down",11:"Left",12:"Right",13:"View",14:"Menu",15:"L3",16:"R3"};
function Content(){
  const [status,setStatus]=useState<State|null>(null);
  const [devices,setDevices]=useState<Device[]>([]);
  const [diagnostics,setDiagnostics]=useState<Diagnostics|null>(null);
  const [device,setDevice]=useState("");
  const [selected,setSelected]=useState("");
  const [editor,setEditor]=useState<Macro|null>(null);
  const [trigger,setTrigger]=useState("L1+R1");
  const [bindings,setBindings]=useState<BackBindings>({});
  const [bindingKey,setBindingKey]=useState<BackKey>("L4");
  const bindingsLoaded=useRef(false);
  const [repeats,setRepeats]=useState(1);
  const [gap,setGap]=useState(250);
  const [recordDelay,setRecordDelay]=useState(3);
  const [recordView,setRecordView]=useState(false);
  const [cancelled,setCancelled]=useState(false);
  const pendingEdges=useRef<Promise<unknown>>(Promise.resolve());
  const localHeld=useRef(new Set<string>());
  const recordingRef=useRef(false);
  const statusRef=useRef<State|null>(null);
  const pollBusy=useRef(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [confirmDelete,setConfirmDelete]=useState(false);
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
  const chosenBindingKey=BACK_KEYS.includes(bindingKey)?bindingKey:BACK_KEYS[0];
  const binding=bindings[chosenBindingKey]??blankBinding();
  const boundCount=BACK_KEYS.filter(k=>bindings[k]?.macroId).length;
  const cleanBindings=Object.fromEntries([...DECK_KEYS,...LEGION_KEYS].filter(k=>bindings[k]?.macroId).map(k=>[k,bindings[k]])) as BackBindings;
  const changeBinding=(key:BackKey,patch:Partial<BackBinding>)=>setBindings(old=>{
    const next={...(old[key]??blankBinding()),...patch};
    const out={...old};
    if(!next.macroId)delete out[key];else out[key]=next;
    return out;
  });
  const label={idle:"待机",countdown:"准备录制",recording:"录制中",armed:"快捷键已启用",playing:"回放中"}[active];
  async function startRecording(){
    setBusy(true);setError("");setCancelled(false);localHeld.current.clear();
    pendingEdges.current=Promise.resolve();
    try{
      const r=await recordCall(device,recordDelay);
      if(!r.ok)throw new Error(r.error||"开始录制失败");
      recordingRef.current=true;setRecordView(true);
      await refresh();
    }catch(e){setError(String(e));toast(String(e));}finally{setBusy(false);}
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
  const recordActive=active==="countdown"||active==="recording";
  function capture(evt:GamepadEvent,down:boolean){
    evt.preventDefault();evt.stopPropagation();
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
  const consume=(e:GamepadEvent)=>{e.preventDefault();e.stopPropagation();};
  if(recordView||recordActive){
    const recSteps=status?.recordSteps??[];
    const count=status?.recordCount??0;
    const saved=status?.macros.find(m=>m.id===status?.recordedId);
    if(!recordActive&&recordingRef.current)recordingRef.current=false;
    return <>
      <PanelSection title="实时录制">
        <Row><div style={{...block,borderLeft:`3px solid ${recordActive?"#ff7075":"#6fe2bc"}`}}>
          <div style={{fontSize:19,fontWeight:700}}>{active==="countdown"?`准备中 · ${Math.ceil(status?.countdown??0)}s`:active==="recording"?"● 正在录制":cancelled?"已取消":saved?"录制已保存":"录制已结束"}</div>
          <div style={subtle}>{status?.source||"正在连接输入设备"}</div>
          <div style={{fontSize:20,marginTop:8,fontWeight:600}}>{count} 个动作 {active==="recording"&&` · ${((status?.recordElapsed??0)/1000).toFixed(1)}s`}</div>
        </div></Row>
        {(error||status?.error)&&<Row><div style={{color:"#ffaaaa"}}>{error||status?.error}</div></Row>}
        {recordActive?<Row><Focusable preferredFocus onButtonDown={e=>capture(e,true)} onButtonUp={e=>capture(e,false)} onOKButton={consume} onCancelButton={consume} onSecondaryButton={consume} onOptionsButton={consume} onGamepadDirection={consume} onActivate={e=>{e.preventDefault();e.stopPropagation();}} onCancel={e=>{e.preventDefault();e.stopPropagation();}} style={{width:"100%",...block}}>
          <div style={subtle}>按手柄任意支持的按键。使用触摸屏停止，或同时按 L3 + R3。录制期间尽量保持焦点在此区域。</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:5,margin:"12px 0"}}>
            {BTN.map(b=><div key={b} style={{padding:"7px 1px",textAlign:"center",borderRadius:5,fontWeight:600,background:status?.recordHeld?.includes(b)?"#4f9e79":"#293745",color:"white"}}>{btnLabel(b)}</div>)}
          </div>
          <div style={subtle}>{count===0?"等待第一次按键…":"最近录制的动作（最多 40 条）"}</div>
          <div style={{maxHeight:240,overflowY:"auto",marginTop:6}}>
            {recSteps.slice().reverse().map((s,i)=><div key={count-i} style={{display:"flex",justifyContent:"space-between",padding:"5px 0",borderBottom:"1px solid #344657",fontSize:13}}><span>{count-i}. {stepsLabel(s)}</span><span>{s.delay}ms</span></div>)}
          </div>
          <div style={{display:"flex",gap:6,marginTop:12}}>
            <button tabIndex={-1} disabled={busy} onPointerUp={()=>void finishRecording(false)} style={{flex:1,padding:"11px 4px",background:"#397aa2",color:"white",border:0,borderRadius:6}}>停止并保存</button>
            <button tabIndex={-1} disabled={busy} onPointerUp={()=>void finishRecording(true)} style={{flex:1,padding:"11px 4px",background:"#394857",color:"white",border:0,borderRadius:6}}>取消录制</button>
          </div>
        </Focusable></Row>:<>
          {recSteps.slice().reverse().map((s,i)=><Row key={count-i}><div style={{...block,display:"flex",justifyContent:"space-between",width:"100%"}}><span>{count-i}. {stepsLabel(s)}</span><span>{s.delay} ms</span></div></Row>)}
          {saved&&<Action onClick={()=>{setRecordView(false);setEditor(saved);}}>查看 / 编辑录制结果</Action>}
          <Action onClick={()=>{setRecordView(false);setError("");}}>返回宏列表</Action>
        </>}
      </PanelSection>
    </>;
  }
  if(editor)return <Editor macro={editor} onBack={()=>setEditor(null)} onSaved={id=>{setEditor(null);setSelected(id);void refresh();}}/>;
  return <>
    <PanelSection>
      <Row><div style={{...block,borderLeft:`3px solid ${idle?"#6d879d":"#6fe2bc"}`}}>
        <div style={pill}>DeckMacro · v0.2.3</div>
        <div style={{fontSize:19,fontWeight:700,marginTop:5}}>{label}</div>
        {active==="armed"&&<div>{status?.backArmed?"背键绑定已启用":status?.armedTrigger+" 触发"} · L3 + R3 解除</div>}
        {active==="playing"&&<div>{status?.backPlaying?status.backPlaying+" · ":""}当前步骤 {status?.progress} · L3 + R3 停止</div>}
        <div style={subtle}>{status?.source||"未选择输入设备"}</div>
      </div></Row>
      {(error||status?.error)&&<Row><div style={{fontSize:12,color:"#ffb6b6"}}>{error||status?.error}</div></Row>}
      {!idle&&<Action disabled={busy} onClick={()=>void run(()=>stopCall())}>停止 / 解除快捷键</Action>}
    </PanelSection>
    <PanelSection title={isLegion?"Legion Go S · 两个背键绑定":"Steam Deck · 四个背键绑定"}>
      <Row><div style={block}>
        <div style={{fontWeight:700,fontSize:15}}>{boundCount} / {BACK_KEYS.length} 已分配</div>
        <div style={subtle}>选择各背键对应的宏，保存后启用。直接监听设备原生按钮，无需 Steam Input 重映射。</div>
      </div></Row>
      {BACK_KEYS.map(k=><Row key={k}>
        <DropdownItem label={k} description={bindings[k]?.macroId?`循环 ${bindings[k]?.repeats===0?"无限":bindings[k]?.repeats} 次 · 间隔 ${bindings[k]?.gap} ms`:"未绑定"}
          disabled={!idle||busy||!status}
          selectedOption={bindings[k]?.macroId??""}
          rgOptions={[option("","不绑定"),...(status?.macros??[]).filter(m=>m.steps.length>0).map(m=>option(m.id,m.name))]}
          onChange={v=>changeBinding(k,{macroId:v.data})}/>
      </Row>)}
      {boundCount>0&&<>
        <Row><DropdownItem label="编辑哪个背键的回放参数" disabled={!idle||busy}
          selectedOption={chosenBindingKey} rgOptions={BACK_KEYS.map(k=>option(k))} onChange={v=>setBindingKey(v.data)}/></Row>
        <NumberEntry label={chosenBindingKey+" 循环（0 = 无限）"} value={binding.repeats} set={n=>changeBinding(chosenBindingKey,{repeats:n})} max={100} disabled={!idle||!binding.macroId}/>
        <NumberEntry label={chosenBindingKey+" 循环间隔（毫秒）"} value={binding.gap} set={n=>changeBinding(chosenBindingKey,{gap:n})} max={60000} disabled={!idle||!binding.macroId}/>
      </>}
      <Action disabled={!idle||busy||!status} onClick={()=>void run(()=>saveBackCall(cleanBindings))}>保存背键配置</Action>
      <Action disabled={!idle||busy||boundCount===0} onClick={()=>void run(()=>armBackCall(cleanBindings),true)}>保存并启用背键</Action>
      <Row><div style={subtle}>再次按同一背键可停止当前宏；按另一个已绑定的背键会安全切换。L3 + R3 停止全部并解除。配置会保存，但重启后需重新启用。</div></Row>
      <Row><div style={subtle}>如游戏本身给背键分配了动作，建议先在 Steam Input 中取消这些背键的游戏映射，避免同时执行原动作。</div></Row>
    </PanelSection>
    <PanelSection title="我的宏">
      <Row><DropdownItem label="当前宏" disabled={!idle||!status?.macros.length}
        selectedOption={selected} rgOptions={(status?.macros??[]).map(m=>option(m.id,`${m.name} · ${m.steps.length}步`))}
        strDefaultLabel="暂无宏" onChange={x=>{setSelected(x.data);setConfirmDelete(false);}}/></Row>
      {macro&&<Row><div style={block}>
        <div style={{fontWeight:600}}>{macro.name}</div>
        <div style={subtle}>{macro.steps.length} 步 · {(duration(macro.steps)/1000).toFixed(3)} s</div>
        {macro.steps.slice(0,4).map((s,i)=><div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:12,marginTop:5}}><span>{stepsLabel(s)}</span><span>{s.delay} ms</span></div>)}
        {macro.steps.length>4&&<div style={subtle}>还有 {macro.steps.length-4} 步…</div>}
      </div></Row>}
      <Action disabled={!idle||!macro||busy} onClick={()=>macro&&setEditor(macro)}>编辑当前宏</Action>
      <Action disabled={!idle||busy} onClick={()=>setEditor({name:"新宏",steps:[]})}>新建空白宏</Action>
      <Action disabled={!idle||!macro||busy} onClick={()=>macro&&setEditor({name:macro.name+" 副本",steps:macro.steps})}>复制当前宏</Action>
      <Action disabled={!idle||!macro||busy} onClick={()=>setConfirmDelete(true)}>删除当前宏</Action>
      {confirmDelete&&macro&&<><Action disabled={busy||!idle} onClick={()=>{setConfirmDelete(false);void run(()=>deleteCall(macro.id));}}>确认删除「{macro.name}」</Action>
      <Action onClick={()=>setConfirmDelete(false)}>取消删除</Action></>}
    </PanelSection>
    <PanelSection title="录制">
      <Row><DropdownItem label="输入手柄" disabled={!idle||busy} selectedOption={device}
        rgOptions={[option("","自动选择（优先原生 HID）"),option("native-legion","Legion Go S 原生 HID"),option("native-deck","Steam Deck 原生 HID"),option("steam-menu","Steam 菜单按键（备用录制）"),...devices.filter(d=>!d.id.startsWith("native-")).map(d=>option(d.id,`${d.name} (${d.id.split("/").pop()})`))]}
        onChange={x=>setDevice(x.data)}/></Row>
      <Action disabled={!idle||busy} onClick={()=>void scan()}>刷新输入设备</Action>
      <Action disabled={!idle||busy} onClick={()=>void diagnose()}>输入设备诊断</Action>
      {diagnostics&&<Row><div style={block}>
        <div style={{fontWeight:700,marginBottom:3}}>诊断结果</div>
        <div style={subtle}>{diagnostics.native}</div>
        <div style={subtle}>HID 节点：{diagnostics.paths.length?diagnostics.paths.join("、"):"未找到"}</div>
        <div style={subtle}>系统 HID 节点：{diagnostics.hidNodes?.join("、")||"无"}</div>
        <div style={subtle}>系统 event 节点：{diagnostics.eventNodes?.join("、")||"无"}</div>
        <div style={subtle}>evdev 手柄：{diagnostics.evdev.length?diagnostics.evdev.join("、"):"未找到"}</div>
        <div style={subtle}>Root：{diagnostics.root?"是":"否"}（UID {diagnostics.uid}） · /dev/uinput：{diagnostics.uinput?"存在":"不存在"}</div>
        {!diagnostics.root&&<div style={{color:"#ffd595"}}>后端未获得 root 权限，请重启 Steam Deck 后重试。</div>}
      </div></Row>}
      <Row><DropdownItem label="录制倒计时" disabled={!idle} selectedOption={recordDelay} rgOptions={[3,5,10].map(n=>option(n,`${n} 秒`))} onChange={x=>setRecordDelay(x.data)}/></Row>
      <Action disabled={!idle||busy} onClick={()=>void startRecording()}>开始录制新宏</Action>
      <Row><div style={subtle}>Legion Go S 请选择原生 HID 或自动选择。录制时留在实时录制界面；若无事件，可改为 Steam 菜单按键备用录制。</div></Row>
    </PanelSection>
    <PanelSection title="普通组合键 / 直接回放">
      <Row><DropdownItem label="游戏内触发键" disabled={!idle} selectedOption={trigger} rgOptions={TRIG.map(t=>option(t))} onChange={x=>setTrigger(x.data)}/></Row>
      <NumberEntry label="循环次数（0 = 无限）" value={repeats} set={setRepeats} max={100} disabled={!idle}/>
      <NumberEntry label="循环间隔（毫秒）" value={gap} set={setGap} max={60000} disabled={!idle}/>
      <Action disabled={!idle||!macro?.steps.length||busy||device==="steam-menu"} onClick={()=>void run(()=>armCall(device,selected,trigger,repeats,gap),true)}>启用游戏内快捷键</Action>
      <Action disabled={!idle||!macro?.steps.length||busy} onClick={()=>void run(()=>playCall(device==="steam-menu"?"":device,selected,repeats,gap),true)}>3 秒后直接回放</Action>
      <Row><div style={subtle}>再次按触发组合键可取消本轮回放。L3 + R3 紧急停止并解除。宏通过虚拟手柄输出，个别游戏可能需调整控制器顺序。自动选择模式找不到输入设备时，只允许最多 60 秒的有限直接回放，需从插件停止。</div></Row>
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
