import type { Step } from "./timing";

export const EDITOR_BUTTONS = ["A","B","X","Y","L1","R1","L2","R2","L3","R3","View","Menu","Up","Down","Left","Right"] as const;
export const EDITOR_ACTIONS = [
  {value:"tap",label:"触发（按下再松开）"},
  {value:"down",label:"按下"},
  {value:"up",label:"松开"},
  {value:"wait",label:"仅等待"},
] as const;

export type EditorPicker = "button" | "action" | null;

// Selection updates only the intended draft step. No backend call, no Steam
// dropdown/modal navigation, and no mutation of other actions or timing.
export function selectEditorOption(steps: Step[], index: number, picker: NonNullable<EditorPicker>, value: string): Step[] {
  if(!Number.isInteger(index)||index<0||index>=steps.length)throw new Error("无效步骤");
  if(picker==="button"){
    if(!EDITOR_BUTTONS.some(b=>b===value))throw new Error("不支持的按键");
    return steps.map((s,i)=>i===index?{...s,button:value}:s);
  }
  const action=EDITOR_ACTIONS.find(a=>a.value===value)?.value;
  if(!action)throw new Error("不支持的动作");
  return steps.map((s,i)=>i!==index?s:{...s,action,...(action==="tap"?{hold:s.hold??80}:{})});
}
