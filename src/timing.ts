// Pure timeline transformation. Delay is time before the current action.
export type Step = { button: string; action: "down" | "up" | "wait" | "tap"; delay: number; hold?: number };
export const MAX_STEP_MS = 600000;
export const MAX_MACRO_MS = 3600000;
export const duration = (steps: Step[]) => steps.reduce((n,s)=>n+s.delay+(s.action==="tap"?(s.hold??80):0),0);

export function uniformTiming(steps: Step[], downMs: number, upMs: number): Step[] {
  if(!Number.isInteger(downMs)||downMs<1||downMs>MAX_STEP_MS||
     !Number.isInteger(upMs)||upMs<0||upMs>MAX_STEP_MS)
    throw new Error("按下时间须为 1–600000 ms，松开间隔须为 0–600000 ms");
  let previous: Step["action"]|undefined;
  const result=steps.map(s=>{
    // Keep explicitly inserted pauses. They add to, rather than replace, the standardized interval.
    if(s.action==="wait")return {...s};
    // First input starts immediately; events after a down use downMs,
    // and events after an up or complete tap use upMs.
    const delay=previous===undefined?0:previous==="down"?downMs:upMs;
    previous=s.action;
    return s.action==="tap"?{...s,delay,hold:downMs}:{...s,delay};
  });
  if(duration(result)>MAX_MACRO_MS)throw new Error("统一设置后的宏时长不能超过一小时");
  return result;
}

export function hasOverlap(steps: Step[]): boolean {
  const held=new Set<string>();
  for(const s of steps){
    if(s.action==="down"){
      if(held.size>0&&!held.has(s.button))return true;
      held.add(s.button);
    }else if(s.action==="up")held.delete(s.button);
    else if(s.action==="tap"&&held.size>0)return true;
  }
  return false;
}
