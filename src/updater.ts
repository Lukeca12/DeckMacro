// The Loader's own install route opens its native confirmation dialog.
// This internal Loader API is version-dependent; if unavailable, fall back
// to the standard Install from URL workflow without modifying files ourselves.
declare const DeckyBackend: undefined | {
  call: (route:string, ...args:unknown[])=>Promise<unknown>;
};

export const VERSION="0.3.1";
export const LATEST_URL="https://github.com/Lukeca12/DeckMacro/releases/latest/download/DeckMacro.zip";
export type UpdateInfo = {current:string;latest:string;available:boolean;url?:string;sha256?:string};
export function canInstallUpdate(){
  return typeof DeckyBackend!=="undefined" && typeof DeckyBackend?.call==="function";
}
export async function requestUpdate(info:UpdateInfo){
  if(!info.available || info.current!==VERSION || !/^\d+\.\d+\.\d+$/.test(info.latest) ||
     info.url!==`https://github.com/Lukeca12/DeckMacro/releases/download/v${info.latest}/DeckMacro.zip` ||
     !info.sha256 || !/^[0-9a-f]{64}$/.test(info.sha256)) throw new Error("版本信息不完整，请重新检查更新");
  if(!canInstallUpdate())throw new Error("当前 Decky 版本未提供插件内安装接口，请使用备用安装链接");
  // InstallType.UPDATE = 2. Decky verifies SHA-256 and prompts before installing.
  await DeckyBackend!.call("utilities/install_plugin",info.url,"DeckMacro",info.latest,info.sha256,2);
}
