const manifest = {"name":"DeckMacro"};
const API_VERSION = 2;
const internalAPIConnection = window.__DECKY_SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED_deckyLoaderAPIInit;
if (!internalAPIConnection) {
    throw new Error('[@decky/api]: Failed to connect to the loader as as the loader API was not initialized. This is likely a bug in Decky Loader.');
}
let api;
try {
    api = internalAPIConnection.connect(API_VERSION, manifest.name);
}
catch {
    api = internalAPIConnection.connect(1, manifest.name);
    console.warn(`[@decky/api] Requested API version ${API_VERSION} but the running loader only supports version 1. Some features may not work.`);
}
if (api._version != API_VERSION) {
    console.warn(`[@decky/api] Requested API version ${API_VERSION} but the running loader only supports version ${api._version}. Some features may not work.`);
}
const callable = api.callable;
const toaster = api.toaster;
const useQuickAccessVisible = api.useQuickAccessVisible;
const definePlugin = (fn) => {
    return (...args) => {
        return fn(...args);
    };
};

const VERSION = "0.4.0";
const LATEST_URL = "https://github.com/Lukeca12/DeckMacro/releases/latest/download/DeckMacro.zip";
function canInstallUpdate() {
    return typeof DeckyBackend !== "undefined" && typeof DeckyBackend?.call === "function";
}
async function requestUpdate(info) {
    if (!info.available || info.current !== VERSION || !/^\d+\.\d+\.\d+$/.test(info.latest) ||
        info.url !== `https://github.com/Lukeca12/DeckMacro/releases/download/v${info.latest}/DeckMacro.zip` ||
        !info.sha256 || !/^[0-9a-f]{64}$/.test(info.sha256))
        throw new Error("版本信息不完整，请重新检查更新");
    if (!canInstallUpdate())
        throw new Error("当前 Decky 版本未提供插件内安装接口，请使用备用安装链接");
    // InstallType.UPDATE = 2. Decky verifies SHA-256 and prompts before installing.
    await DeckyBackend.call("utilities/install_plugin", info.url, "DeckMacro", info.latest, info.sha256, 2);
}

const MAX_STEP_MS = 600000;
const MAX_MACRO_MS = 3600000;
const duration = (steps) => steps.reduce((n, s) => n + s.delay + (s.action === "tap" ? (s.hold ?? 80) : 0), 0);
function uniformTiming(steps, downMs, upMs) {
    if (!Number.isInteger(downMs) || downMs < 1 || downMs > MAX_STEP_MS ||
        !Number.isInteger(upMs) || upMs < 0 || upMs > MAX_STEP_MS)
        throw new Error("按下时间须为 1–600000 ms，松开间隔须为 0–600000 ms");
    let previous;
    const result = steps.map(s => {
        // Keep explicitly inserted pauses. They add to, rather than replace, the standardized interval.
        if (s.action === "wait")
            return { ...s };
        // First input starts immediately; events after a down use downMs,
        // and events after an up or complete tap use upMs.
        const delay = previous === undefined ? 0 : previous === "down" ? downMs : upMs;
        previous = s.action;
        return s.action === "tap" ? { ...s, delay, hold: downMs } : { ...s, delay };
    });
    if (duration(result) > MAX_MACRO_MS)
        throw new Error("统一设置后的宏时长不能超过一小时");
    return result;
}
function hasOverlap(steps) {
    const held = new Set();
    for (const s of steps) {
        if (s.action === "down") {
            if (held.size > 0 && !held.has(s.button))
                return true;
            held.add(s.button);
        }
        else if (s.action === "up")
            held.delete(s.button);
        else if (s.action === "tap" && held.size > 0)
            return true;
    }
    return false;
}

const EDGES = ["vgp_onbuttondown", "vgp_onbuttonup"];
const ACTIONS = ["vgp_ondirection", "vgp_onactivate", "vgp_oncancel", "vgp_onok", "vgp_onsecondary", "vgp_onoptions", "vgp_onmenu"];
const NAV_KEYS = new Set(["Enter", " ", "Escape", "Backspace", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "GamepadA", "GamepadB", "GamepadX", "GamepadY"]);
const SYSTEM = new Set([27, 28]); // Steam / Quick Access remain escape routes.
function consumeNavigation(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
}
function installRecordGuard(doc, surface, edge, recover) {
    const target = doc.defaultView ?? doc;
    const active = () => surface.isConnected && !doc.hidden && surface.getClientRects().length > 0;
    const gamepad = (event) => {
        if (!active())
            return;
        const e = event;
        if (SYSTEM.has(e.detail?.button))
            return;
        consumeNavigation(e);
        if (EDGES.includes(e.type))
            edge(e, e.type === EDGES[0]);
        recover();
    };
    const key = (event) => {
        if (active() && NAV_KEYS.has(event.key)) {
            consumeNavigation(event);
            recover();
        }
    };
    const click = (event) => {
        // Controller activation can also synthesize a click on the header Back
        // button. Real touch/pointer actions (including stop/save) are allowed.
        if (active() && event.detail === 0) {
            consumeNavigation(event);
            recover();
        }
    };
    const blur = () => { if (active())
        recover(); };
    const options = { capture: true, passive: false };
    for (const name of [...EDGES, ...ACTIONS])
        target.addEventListener(name, gamepad, options);
    for (const name of ["keydown", "keyup"])
        target.addEventListener(name, key, options);
    target.addEventListener("click", click, options);
    surface.addEventListener("vgp_onblur", blur);
    return () => {
        for (const name of [...EDGES, ...ACTIONS])
            target.removeEventListener(name, gamepad, options);
        for (const name of ["keydown", "keyup"])
            target.removeEventListener(name, key, options);
        target.removeEventListener("click", click, options);
        surface.removeEventListener("vgp_onblur", blur);
    };
}
// Steam's navigation focus is separate from DOM focus. Match only our own
// recorder element; never move focus to unrelated menu nodes.
function findRecordNode(trees, surface) {
    if (!Array.isArray(trees))
        return undefined;
    const seen = new Set();
    const queue = trees.map(t => t?.Root ?? t?.m_Root).filter(Boolean);
    for (let i = 0; i < queue.length && i < 10000; i++) {
        const n = queue[i];
        if (!n || seen.has(n))
            continue;
        seen.add(n);
        if ((n.Element ?? n.m_element) === surface && typeof n.BTakeFocus === "function")
            return n;
        const children = n.Children ?? n.m_rgChildren ?? n.m_Children;
        if (Array.isArray(children))
            queue.push(...children);
    }
    return undefined;
}

const EDITOR_BUTTONS = ["A", "B", "X", "Y", "L1", "R1", "L2", "R2", "L3", "R3", "View", "Menu", "Up", "Down", "Left", "Right"];
const EDITOR_ACTIONS = [
    { value: "tap", label: "触发（按下再松开）" },
    { value: "down", label: "按下" },
    { value: "up", label: "松开" },
    { value: "wait", label: "仅等待" },
];
// Selection updates only the intended draft step. No backend call, no Steam
// dropdown/modal navigation, and no mutation of other actions or timing.
function selectEditorOption(steps, index, picker, value) {
    if (!Number.isInteger(index) || index < 0 || index >= steps.length)
        throw new Error("无效步骤");
    if (picker === "button") {
        if (!EDITOR_BUTTONS.some(b => b === value))
            throw new Error("不支持的按键");
        return steps.map((s, i) => i === index ? { ...s, button: value } : s);
    }
    const action = EDITOR_ACTIONS.find(a => a.value === value)?.value;
    if (!action)
        throw new Error("不支持的动作");
    return steps.map((s, i) => i !== index ? s : { ...s, action, ...(action === "tap" ? { hold: s.hold ?? 80 } : {}) });
}

const MODES = { once: "按一下 · 执行一次", toggle: "按一下 · 循环，再按停止", hold: "按住 · 循环，松开停止" };
const modeOf = (b) => b.mode ?? (b.repeats === 0 ? "toggle" : "once");
const DECK_KEYS = ["L4", "L5", "R4", "R5"];
const LEGION_KEYS = ["Y1", "Y2"];
const blankBinding = () => ({ macroId: "", repeats: 1, gap: 250, mode: "once" });
const checkUpdateCall = callable("check_update");
const stateCall = callable("state");
const devicesCall = callable("devices");
const diagnosticsCall = callable("input_diagnostics");
const saveCall = callable("save_macro");
const deleteCall = callable("delete_macro");
const uiEventsCall = callable("ui_record_events");
const cancelRecordCall = callable("cancel_record");
const recordCall = callable("start_record");
const armCall = callable("arm_macro");
const saveBackCall = callable("save_back_bindings");
const armBackCall = callable("arm_back");
const playCall = callable("play_macro");
const stopCall = callable("stop");
const outputDevicesCall = callable("output_devices");
const setOutputCall = callable("set_output");
const BTN = EDITOR_BUTTONS;
const TRIG = ["L1+R1", "View+Menu", "L1+Y", "R1+X", "L3+Y"];
const DISPLAY = { Up: "↑", Down: "↓", Left: "←", Right: "→", View: "View", Menu: "Menu" };
const btnLabel = (b) => DISPLAY[b] || b;
const blank = () => ({ button: "A", action: "tap", delay: 100, hold: 80 });
const stepsLabel = (s) => s.action === "wait" ? "等待" :
    `${btnLabel(s.button)} ${s.action === "tap" ? `触发 · 按住 ${s.hold ?? 80} ms` : s.action === "down" ? "按下" : "松开"}`;
const option = (v, label) => ({ data: v, label: label ?? String(v) });
const toast = (body) => toaster.toast({ title: "DeckMacro", body });
const block = { padding: "9px 10px", borderRadius: 7, background: "#172331", color: "#dfe8f1" };
const subtle = { color: "#b6c4d1", fontSize: 12, lineHeight: 1.5 };
const num = (x) => /^\d+$/.test(x) ? Number(x) : NaN;
function Row({ children }) { return SP_JSX.jsx(DFL.PanelSectionRow, { children: children }); }
function Action({ children, onClick, disabled = false }) {
    return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.ButtonItem, { layout: "below", onClick: onClick, disabled: disabled, children: children }) });
}
function MenuLink({ title, subtitle, onClick, disabled = false }) {
    return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.ButtonItem, { layout: "below", onClick: onClick, disabled: disabled, children: SP_JSX.jsxs("div", { style: { display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", padding: "2px 0" }, children: [SP_JSX.jsxs("div", { style: { flex: 1, minWidth: 0 }, children: [SP_JSX.jsx("div", { style: { fontSize: 15, fontWeight: 600, overflowWrap: "anywhere" }, children: title }), subtitle && SP_JSX.jsx("div", { style: { ...subtle, marginTop: 3 }, children: subtitle })] }), SP_JSX.jsx("span", { "aria-hidden": "true", style: { fontSize: 22, opacity: 0.7 }, children: "\u203A" })] }) }) });
}
function Back({ onClick, label = "返回首页" }) {
    return SP_JSX.jsx(DFL.PanelSection, { children: SP_JSX.jsxs(Action, { onClick: onClick, children: ["\u2039 ", label] }) });
}
function NumberEntry({ label, value, set, max, min = 0, disabled = false }) {
    const [raw, setRaw] = SP_REACT.useState(String(value));
    SP_REACT.useEffect(() => setRaw(String(value)), [value]);
    const invalid = !Number.isInteger(num(raw)) || num(raw) > max || num(raw) < min;
    return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.TextField, { label: label, value: raw, disabled: disabled, mustBeNumeric: true, onChange: e => { const v = e.currentTarget.value; setRaw(v); const n = num(v); if (Number.isInteger(n) && n >= min && n <= max)
                set(n); }, onBlur: () => setRaw(String(value)), description: invalid ? `请输入 ${min}–${max}；无效值不会保存` : undefined }) });
}
function Editor({ macro, onBack, onSaved }) {
    const [draft, setDraft] = SP_REACT.useState(() => ({ ...macro, steps: macro.steps.map(s => ({ ...s })) }));
    const [selected, setSelected] = SP_REACT.useState(0);
    const [stepOpen, setStepOpen] = SP_REACT.useState(false);
    const [picker, setPicker] = SP_REACT.useState(null);
    const [timingOpen, setTimingOpen] = SP_REACT.useState(false);
    const [downMs, setDownMs] = SP_REACT.useState(50);
    const [upMs, setUpMs] = SP_REACT.useState(50);
    const [timingUndo, setTimingUndo] = SP_REACT.useState(null);
    const [busy, setBusy] = SP_REACT.useState(false);
    const [discard, setDiscard] = SP_REACT.useState(false);
    const [error, setError] = SP_REACT.useState("");
    const dirty = JSON.stringify(draft) !== JSON.stringify(macro);
    const current = draft.steps[selected];
    const pageSize = 6;
    const page = Math.floor(selected / pageSize);
    const pages = Math.max(1, Math.ceil(draft.steps.length / pageSize));
    const update = (patch) => { setTimingUndo(null); setDraft(d => ({ ...d, steps: d.steps.map((s, i) => i === selected ? { ...s, ...patch } : s) })); };
    const setSteps = (steps) => { setTimingUndo(null); setDraft(d => ({ ...d, steps })); };
    function insert(where, s) {
        const at = draft.steps.length === 0 ? 0 : selected + (where === "after" ? 1 : 0);
        const next = [...draft.steps];
        next.splice(at, 0, s);
        setSteps(next);
        setSelected(at);
        setStepOpen(true);
    }
    function swap(to) {
        if (to < 0 || to >= draft.steps.length)
            return;
        const next = [...draft.steps];
        [next[selected], next[to]] = [next[to], next[selected]];
        setSteps(next);
        setSelected(to);
    }
    function remove() {
        const next = draft.steps.filter((_, i) => i !== selected);
        setSteps(next);
        setSelected(Math.max(0, Math.min(selected, next.length - 1)));
        setStepOpen(false);
    }
    async function save() {
        setBusy(true);
        setError("");
        try {
            const r = await saveCall(draft);
            if (!r.ok || !r.data?.id)
                throw new Error(r.error || "保存失败");
            toast("宏已保存");
            onSaved(r.data.id);
        }
        catch (e) {
            setError(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    let timingPreview = null;
    let timingError = "";
    if (timingOpen) {
        try {
            timingPreview = uniformTiming(draft.steps, downMs, upMs);
        }
        catch (e) {
            timingError = String(e);
        }
    }
    if (timingOpen)
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Back, { onClick: () => setTimingOpen(false), label: "\u8FD4\u56DE\u5B8F\u7F16\u8F91\u5668" }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u7EDF\u4E00\u5EF6\u65F6", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontWeight: 600 }, children: ["\u6309\u4E0B ", downMs, " ms \u2192 \u677E\u5F00 ", upMs, " ms \u2192 \u4E0B\u4E00\u952E"] }), SP_JSX.jsx("div", { style: subtle, children: "\u4E00\u6B21\u4FEE\u6539\u6574\u4E2A\u5B8F\u7684\u6309\u952E\u95F4\u9694\u3002\u9996\u4E2A\u6309\u952E\u7ACB\u5373\u6267\u884C\uFF0C\u624B\u52A8\u6DFB\u52A0\u7684\u7B49\u5F85\u4FDD\u7559\u3002" })] }) }), SP_JSX.jsx(NumberEntry, { label: "\u6309\u4E0B\u4FDD\u6301\uFF08\u6BEB\u79D2\uFF09", value: downMs, set: setDownMs, min: 1, max: 600000 }), SP_JSX.jsx(NumberEntry, { label: "\u677E\u5F00\u540E\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09", value: upMs, set: setUpMs, max: 600000 }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { fontWeight: 600 }, children: "\u5E38\u7528\u9884\u8BBE" }) }), [30, 50, 100, 200].map(ms => SP_JSX.jsxs(Action, { onClick: () => { setDownMs(ms); setUpMs(ms); }, children: [downMs === ms && upMs === ms ? "✓ " : "", ms, " / ", ms, " ms"] }, ms)), hasOverlap(draft.steps) && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { ...subtle, color: "#ffd595" }, children: "\u5305\u542B\u7EC4\u5408\u952E\uFF1A\u4FDD\u7559\u539F\u6309\u4E0B/\u677E\u5F00\u987A\u5E8F\uFF0C\u6309\u4E8B\u4EF6\u7EDF\u4E00\u95F4\u9694\uFF1B\u91CD\u53E0\u671F\u95F4\u5355\u952E\u7684\u5B9E\u9645\u4FDD\u6301\u65F6\u95F4\u53EF\u80FD\u66F4\u957F\u3002" }) }), timingError && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: timingError }) }), timingPreview && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontWeight: 600 }, children: ["\u603B\u65F6\u957F ", (duration(draft.steps) / 1000).toFixed(3), " s \u2192 ", (duration(timingPreview) / 1000).toFixed(3), " s"] }), SP_JSX.jsx("div", { style: subtle, children: "\u6700\u540E\u4E00\u6B21\u677E\u5F00\u540E\u7684\u5FAA\u73AF\u7B49\u5F85\u4ECD\u7531\u5FAA\u73AF\u95F4\u9694\u8BBE\u7F6E\u51B3\u5B9A\uFF1B\u5E94\u7528\u540E\u53EF\u7EE7\u7EED\u9010\u6B65\u7F16\u8F91\u3002" })] }) }), SP_JSX.jsx(Action, { disabled: !timingPreview || !draft.steps.some(s => s.action !== "wait"), onClick: () => { if (!timingPreview)
                                return; setSteps(timingPreview); setTimingUndo(draft.steps); setTimingOpen(false); }, children: "\u5E94\u7528\u5230\u6574\u4E2A\u5B8F" })] })] });
    const held = new Set();
    for (const s of draft.steps) {
        if (s.action === "down")
            held.add(s.button);
        else if (s.action === "up")
            held.delete(s.button);
    }
    function choose(value) {
        if (!picker || !current)
            return;
        try {
            setSteps(selectEditorOption(draft.steps, selected, picker, value));
            setPicker(null);
        }
        catch (e) {
            setError(String(e));
        }
    }
    if (stepOpen && current && picker)
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Back, { onClick: () => setPicker(null), label: `返回步骤 ${selected + 1}` }), SP_JSX.jsxs(DFL.PanelSection, { title: picker === "button" ? "选择按键" : "选择动作", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: subtle, children: ["\u6B65\u9AA4 ", selected + 1, " / ", draft.steps.length] }), SP_JSX.jsxs("div", { children: [stepsLabel(current), " \u00B7 ", current.delay, " ms"] })] }) }), picker === "button" ? BTN.map(b => SP_JSX.jsxs(Action, { onClick: () => choose(b), children: [current.button === b ? "✓ " : "", btnLabel(b)] }, b)) :
                            EDITOR_ACTIONS.map(a => SP_JSX.jsxs(Action, { onClick: () => choose(a.value), children: [current.action === a.value ? "✓ " : "", a.label] }, a.value)), error && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: error }) })] })] });
    if (stepOpen && current)
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Back, { onClick: () => setStepOpen(false), label: "\u8FD4\u56DE\u65F6\u95F4\u7EBF" }), SP_JSX.jsxs(DFL.PanelSection, { title: `步骤 ${selected + 1} / ${draft.steps.length}`, children: [SP_JSX.jsx(MenuLink, { title: "\u52A8\u4F5C", subtitle: EDITOR_ACTIONS.find(a => a.value === current.action)?.label, disabled: busy, onClick: () => { setError(""); setPicker("action"); } }), current.action !== "wait" && SP_JSX.jsx(MenuLink, { title: "\u6309\u952E", subtitle: btnLabel(current.button), disabled: busy, onClick: () => { setError(""); setPicker("button"); } }), SP_JSX.jsx(NumberEntry, { label: "\u4E0E\u4E0A\u4E00\u6B65\u7684\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09", value: current.delay, set: n => update({ delay: n }), max: 600000 }), current.action === "tap" && SP_JSX.jsx(NumberEntry, { label: "\u6309\u4F4F\u65F6\u95F4\uFF08\u6BEB\u79D2\uFF09", value: current.hold ?? 80, set: n => update({ hold: n }), min: 1, max: 600000 }, selected), SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.max(0, current.delay - 100) }), children: "\u95F4\u9694 \u2212100 ms" }), SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.min(600000, current.delay + 100) }), children: "\u95F4\u9694 +100 ms" }), SP_JSX.jsx(Action, { onClick: () => setSelected(selected - 1), disabled: selected === 0, children: "\u7F16\u8F91\u4E0A\u4E00\u6B65" }), SP_JSX.jsx(Action, { onClick: () => setSelected(selected + 1), disabled: selected === draft.steps.length - 1, children: "\u7F16\u8F91\u4E0B\u4E00\u6B65" }), error && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: error }) }), SP_JSX.jsx(Action, { onClick: save, disabled: busy || !draft.name.trim(), children: "\u4FDD\u5B58\u6574\u4E2A\u5B8F" }), SP_JSX.jsx(Action, { onClick: () => setStepOpen(false), children: "\u8FD4\u56DE\u65F6\u95F4\u7EBF" })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u6B65\u9AA4\u64CD\u4F5C", children: [SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.max(0, current.delay - 10) }), children: "\u5EF6\u65F6 \u221210 ms" }), SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.min(600000, current.delay + 10) }), children: "\u5EF6\u65F6 +10 ms" }), SP_JSX.jsx(Action, { onClick: () => swap(selected - 1), disabled: selected === 0, children: "\u5411\u524D\u79FB\u52A8\u4E00\u6B65" }), SP_JSX.jsx(Action, { onClick: () => swap(selected + 1), disabled: selected === draft.steps.length - 1, children: "\u5411\u540E\u79FB\u52A8\u4E00\u6B65" }), SP_JSX.jsx(Action, { onClick: () => insert("before", blank()), disabled: draft.steps.length >= 6000, children: "\u5728\u524D\u9762\u63D2\u5165\u52A8\u4F5C" }), SP_JSX.jsx(Action, { onClick: () => insert("after", { ...current }), disabled: draft.steps.length >= 6000, children: "\u590D\u5236\u6B65\u9AA4" }), SP_JSX.jsx(Action, { onClick: remove, children: "\u5220\u9664\u6B65\u9AA4" })] })] });
    return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(DFL.PanelSection, { title: "\u5B8F\u7F16\u8F91\u5668", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontSize: 20, fontWeight: 700 }, children: [draft.steps.length, " \u6B65 \u00B7 ", (duration(draft.steps) / 1000).toFixed(3), " s"] }), SP_JSX.jsxs("div", { style: subtle, children: [dirty || !macro.id ? "尚未保存" : "已保存", " \u00B7 \u5EF6\u65F6\u6307\u52A8\u4F5C\u524D\u7B49\u5F85\u65F6\u95F4\uFF1B\u89E6\u53D1\u4F1A\u81EA\u52A8\u6309\u4E0B\u518D\u677E\u5F00"] })] }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.TextField, { label: "\u5B8F\u540D\u79F0", value: draft.name, onChange: e => { const name = e.currentTarget.value; setDraft(d => ({ ...d, name })); } }) }), held.size > 0 && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...subtle, color: "#ffd595" }, children: ["\u672B\u5C3E\u4ECD\u6309\u4F4F\uFF1A", [...held].map(btnLabel).join("、"), "\u3002\u56DE\u653E\u7ED3\u675F\u4F1A\u81EA\u52A8\u677E\u5F00\u3002"] }) }), error && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: error }) }), SP_JSX.jsx(MenuLink, { title: "\u7EDF\u4E00\u5EF6\u65F6", subtitle: "\u6279\u91CF\u8BBE\u7F6E\u6309\u4E0B\u4FDD\u6301\u548C\u677E\u5F00\u95F4\u9694", disabled: busy || !draft.steps.some(s => s.action !== "wait"), onClick: () => setTimingOpen(true) }), timingUndo && SP_JSX.jsx(Action, { onClick: () => { setSteps(timingUndo); setTimingUndo(null); setSelected(0); }, children: "\u64A4\u9500\u7EDF\u4E00\u5EF6\u65F6\uFF08\u6062\u590D\u5E94\u7528\u524D\u65F6\u95F4\u7EBF\uFF09" }), SP_JSX.jsx(Action, { onClick: save, disabled: busy || !draft.name.trim() || draft.steps.length > 6000, children: "\u4FDD\u5B58\u5E76\u8FD4\u56DE" }), SP_JSX.jsx(Action, { onClick: () => dirty ? setDiscard(true) : onBack(), disabled: busy, children: "\u8FD4\u56DE" }), discard && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { onClick: onBack, children: "\u653E\u5F03\u672A\u4FDD\u5B58\u7684\u4FEE\u6539" }), SP_JSX.jsx(Action, { onClick: () => setDiscard(false), children: "\u7EE7\u7EED\u7F16\u8F91" })] })] }), SP_JSX.jsxs(DFL.PanelSection, { title: `动作时间线 · ${page + 1}/${pages}`, children: [!current && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u7A7A\u5B8F\u3002\u53EF\u4EE5\u63D2\u5165\u4E00\u4E2A\u6309\u952E\u6216\u7B49\u5F85\u52A8\u4F5C\u3002" }) }), draft.steps.slice(page * pageSize, (page + 1) * pageSize).map((s, i) => {
                        const idx = page * pageSize + i;
                        return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.ButtonItem, { layout: "below", onClick: () => { setSelected(idx); setStepOpen(true); }, children: SP_JSX.jsxs("div", { style: { display: "flex", alignItems: "center", gap: 8, textAlign: "left", width: "100%", color: idx === selected ? "#a0d9ff" : "white" }, children: [SP_JSX.jsxs("div", { style: { width: 28, fontSize: 12 }, children: [idx === selected ? "▶ " : "", idx + 1] }), SP_JSX.jsx("div", { style: { flex: 1, fontWeight: 600 }, children: stepsLabel(s) }), SP_JSX.jsxs("div", { style: { fontVariantNumeric: "tabular-nums", fontSize: 12 }, children: [s.delay, " ms"] })] }) }) }, idx);
                    }), pages > 1 && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { onClick: () => setSelected(Math.max(0, (page - 1) * pageSize)), disabled: page === 0, children: "\u4E0A\u4E00\u9875" }), SP_JSX.jsx(Action, { onClick: () => setSelected(Math.min(draft.steps.length - 1, (page + 1) * pageSize)), disabled: page + 1 >= pages, children: "\u4E0B\u4E00\u9875" }), SP_JSX.jsx(NumberEntry, { label: "\u8DF3\u5230\u6B65\u9AA4", value: selected + 1, min: 1, max: draft.steps.length, set: n => setSelected(n - 1) }), SP_JSX.jsxs(Action, { onClick: () => setStepOpen(true), children: ["\u7F16\u8F91\u7B2C ", selected + 1, " \u6B65"] })] })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u6DFB\u52A0\u52A8\u4F5C", children: [SP_JSX.jsx(Action, { onClick: () => { const next = [...draft.steps, blank()]; setSteps(next); setSelected(next.length - 1); setStepOpen(true); setPicker("button"); }, disabled: draft.steps.length >= 6000, children: "\uFF0B \u6DFB\u52A0\u6309\u952E" }), SP_JSX.jsx(Action, { onClick: () => { const next = [...draft.steps, { button: "A", action: "wait", delay: 1000 }]; setSteps(next); setSelected(next.length - 1); setStepOpen(true); }, disabled: draft.steps.length >= 6000, children: "\uFF0B \u6DFB\u52A0\u7B49\u5F85" })] })] });
}
const UI_BUTTONS = { 1: "A", 2: "B", 3: "X", 4: "Y", 5: "L1", 6: "R1", 7: "L2", 8: "R2", 9: "Up", 10: "Down", 11: "Left", 12: "Right", 13: "View", 14: "Menu", 15: "L3", 16: "R3" };
function Content() {
    const quickAccessVisible = useQuickAccessVisible();
    const [screen, setScreen] = SP_REACT.useState("home");
    const [settingsParent, setSettingsParent] = SP_REACT.useState("home");
    const [macroPage, setMacroPage] = SP_REACT.useState(0);
    const [updateInfo, setUpdateInfo] = SP_REACT.useState(null);
    const [status, setStatus] = SP_REACT.useState(null);
    const [devices, setDevices] = SP_REACT.useState([]);
    const [outputDevices, setOutputDevices] = SP_REACT.useState([]);
    const [diagnostics, setDiagnostics] = SP_REACT.useState(null);
    const [device, setDevice] = SP_REACT.useState("");
    const [selected, setSelected] = SP_REACT.useState("");
    const [editor, setEditor] = SP_REACT.useState(null);
    const [trigger, setTrigger] = SP_REACT.useState("L1+R1");
    const [bindings, setBindings] = SP_REACT.useState({});
    const [bindingKey, setBindingKey] = SP_REACT.useState("L4");
    const [pickPage, setPickPage] = SP_REACT.useState(0);
    const [bindingNotice, setBindingNotice] = SP_REACT.useState("");
    const bindingsLoaded = SP_REACT.useRef(false);
    const [repeats, setRepeats] = SP_REACT.useState(1);
    const [gap, setGap] = SP_REACT.useState(250);
    const [recordDelay, setRecordDelay] = SP_REACT.useState(3);
    const [recordView, setRecordView] = SP_REACT.useState(false);
    const [recordStarting, setRecordStarting] = SP_REACT.useState(false);
    const recordSurface = SP_REACT.useRef(null);
    const recordEdge = SP_REACT.useRef(() => { });
    const recoverRecordFocus = SP_REACT.useRef(() => { });
    const [cancelled, setCancelled] = SP_REACT.useState(false);
    const pendingEdges = SP_REACT.useRef(Promise.resolve());
    const localHeld = SP_REACT.useRef(new Set());
    const recordingRef = SP_REACT.useRef(false);
    const statusRef = SP_REACT.useRef(null);
    const pollBusy = SP_REACT.useRef(false);
    const [error, setError] = SP_REACT.useState("");
    const [busy, setBusy] = SP_REACT.useState(false);
    const [confirmDelete, setConfirmDelete] = SP_REACT.useState(false);
    function go(next) { setScreen(next); setError(""); setConfirmDelete(false); }
    const lastRec = SP_REACT.useRef(null);
    const seenState = SP_REACT.useRef(false);
    const catalog = SP_REACT.useRef({ revision: "", macros: [] });
    const requestVersion = SP_REACT.useRef(0);
    const isMounted = SP_REACT.useRef(true);
    async function refresh() {
        try {
            const request = ++requestVersion.current;
            const remote = await stateCall(catalog.current.revision);
            if (!isMounted.current || request !== requestVersion.current)
                return;
            if (remote.macros)
                catalog.current = { revision: remote.catalogRevision, macros: remote.macros };
            const s = { ...remote, macros: catalog.current.macros };
            setStatus(s);
            statusRef.current = s;
            if (!bindingsLoaded.current) {
                setBindings(s.backBindings ?? {});
                bindingsLoaded.current = true;
            }
            else {
                // Macros may be deleted; never leave an invalid dropdown selection.
                setBindings(old => Object.fromEntries(Object.entries(old).filter(([, b]) => s.macros.some(m => m.id === b?.macroId))));
            }
            if (s.recordedId && s.recordedId !== lastRec.current && s.macros.some(m => m.id === s.recordedId)) {
                setSelected(s.recordedId);
                if (seenState.current)
                    toast("录制宏已保存，可进入编辑器修改每一步");
            }
            if (s.recordedId)
                lastRec.current = s.recordedId;
            seenState.current = true;
            setSelected(prev => s.macros.some(m => m.id === prev) ? prev : s.macros[0]?.id ?? "");
        }
        catch (e) {
            if (isMounted.current)
                setError("后端连接失败：" + String(e));
        }
    }
    async function scan() {
        try {
            const ds = await devicesCall();
            if (!isMounted.current)
                return;
            setDevices(ds);
            setDevice(prev => ds.some(d => d.id === prev) || prev === "steam-menu" ? prev : "");
        }
        catch (e) {
            if (isMounted.current)
                setError(String(e));
        }
    }
    async function scanOutputs() {
        try {
            setOutputDevices(await outputDevicesCall());
        }
        catch (e) {
            setError("读取输出设备失败：" + String(e));
        }
    }
    async function changeOutput(mode, target = "") {
        await run(() => setOutputCall(mode, target));
    }
    async function diagnose() {
        setBusy(true);
        setError("");
        try {
            const result = await diagnosticsCall();
            if (!result.ok || !result.data)
                throw new Error(result.error || "诊断失败");
            setDiagnostics(result.data);
            await scan();
        }
        catch (e) {
            setError(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    SP_REACT.useEffect(() => {
        isMounted.current = true;
        void refresh();
        void scan();
        let last = 0;
        const timer = window.setInterval(async () => {
            const fast = recordingRef.current || statusRef.current?.mode === "recording" || statusRef.current?.mode === "countdown";
            if (pollBusy.current || (!fast && Date.now() - last < 1000))
                return;
            pollBusy.current = true;
            last = Date.now();
            try {
                await refresh();
            }
            finally {
                pollBusy.current = false;
            }
        }, 200);
        return () => { isMounted.current = false; window.clearInterval(timer); };
    }, []);
    async function run(fn, close = false) {
        setBusy(true);
        setError("");
        try {
            const r = await fn();
            if (!r.ok)
                throw new Error(r.error || "操作失败");
            await refresh();
            if (close)
                DFL.Navigation.CloseSideMenus();
        }
        catch (e) {
            setError(String(e));
            toast(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    const active = status?.mode ?? "idle";
    const idle = active === "idle";
    const macro = status?.macros.find(m => m.id === selected);
    const isLegion = devices.some(d => d.id === "native-legion" ? d.available : /legion go s/i.test(d.name)) || diagnostics?.native.startsWith("Legion Go S") || device === "native-legion";
    const BACK_KEYS = isLegion ? LEGION_KEYS : DECK_KEYS;
    const chosenBindingKey = bindingKey;
    const binding = bindings[chosenBindingKey] ?? blankBinding();
    const boundCount = BACK_KEYS.filter(k => bindings[k]?.macroId).length;
    const cleanBindings = Object.fromEntries([...DECK_KEYS, ...LEGION_KEYS].filter(k => bindings[k]?.macroId).map(k => [k, bindings[k]]));
    const changeBinding = (key, patch) => setBindings(old => {
        const next = { ...(old[key] ?? blankBinding()), ...patch };
        const out = { ...old };
        if (!next.macroId)
            delete out[key];
        else
            out[key] = next;
        return out;
    });
    async function saveBinding(enable = false) {
        setBusy(true);
        setError("");
        setBindingNotice("");
        try {
            const r = await saveBackCall(cleanBindings);
            if (!r.ok || !r.data)
                throw new Error(r.error || "保存绑定失败");
            setBindings(r.data);
            setBindingNotice("绑定已保存");
            if (enable) {
                const a = await armBackCall(r.data);
                if (!a.ok)
                    throw new Error("绑定已保存，但启用失败：" + (a.error || "未知错误"));
                setBindingNotice("背键已启用 · 可返回游戏测试");
            }
            await refresh();
        }
        catch (e) {
            setError(String(e));
            await refresh();
        }
        finally {
            setBusy(false);
        }
    }
    const savedBoundCount = BACK_KEYS.filter(k => status?.backBindings?.[k]?.macroId).length;
    const bindingsDirty = BACK_KEYS.some(k => JSON.stringify(bindings[k] ?? null) !== JSON.stringify(status?.backBindings?.[k] ?? null));
    async function checkUpdate() {
        setBusy(true);
        setError("");
        setUpdateInfo(null);
        try {
            const result = await checkUpdateCall();
            if (!result.ok || !result.data)
                throw new Error(result.error || "检查更新失败");
            setUpdateInfo(result.data);
        }
        catch (e) {
            setError(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    async function installUpdate() {
        if (!updateInfo || !idle)
            return;
        setBusy(true);
        setError("");
        try {
            const fresh = await stateCall(catalog.current.revision);
            if (fresh.mode !== "idle")
                throw new Error("请先停止录制或回放");
            await requestUpdate(updateInfo);
            toast("请在 Decky 安装确认窗口中选择更新");
        }
        catch (e) {
            setError(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    const label = { idle: "待机", countdown: "准备录制", recording: "录制中", armed: "快捷键已启用", playing: "回放中" }[active];
    async function startRecording() {
        setBusy(true);
        setError("");
        setCancelled(false);
        localHeld.current.clear();
        pendingEdges.current = Promise.resolve();
        setRecordStarting(true);
        setRecordView(true);
        recordingRef.current = true;
        try {
            const r = await recordCall(device, recordDelay);
            if (!r.ok)
                throw new Error(r.error || "开始录制失败");
            await refresh();
        }
        catch (e) {
            recordingRef.current = false;
            setRecordView(false);
            setError(String(e));
            toast(String(e));
        }
        finally {
            setRecordStarting(false);
            setBusy(false);
        }
    }
    async function finishRecording(discard = false) {
        setBusy(true);
        recordingRef.current = false;
        try {
            await pendingEdges.current;
            const r = await (discard ? cancelRecordCall() : stopCall());
            if (!r.ok)
                throw new Error(r.error || "停止失败");
            setCancelled(discard);
            await refresh();
        }
        catch (e) {
            setError(String(e));
        }
        finally {
            setBusy(false);
        }
    }
    const recordActive = recordStarting || active === "countdown" || active === "recording";
    function capture(evt, down) {
        if (evt.detail?.button === 27 || evt.detail?.button === 28)
            return;
        consumeNavigation(evt);
        if (statusRef.current?.mode !== "recording" || !statusRef.current?.source.includes("Steam 菜单按键") || busy)
            return;
        const button = UI_BUTTONS[evt.detail?.button];
        if (!button || evt.detail?.is_repeat || localHeld.current.has(button) === down)
            return;
        if (down)
            localHeld.current.add(button);
        else
            localHeld.current.delete(button);
        const edge = { button, down, stamp: performance.now() };
        pendingEdges.current = pendingEdges.current.then(async () => {
            const r = await uiEventsCall([edge]);
            if (!r.ok)
                throw new Error(r.error || "输入上传失败");
        }).catch(e => setError(String(e)));
    }
    recordEdge.current = capture;
    const consume = (e) => {
        const button = e.detail?.button;
        if (button === 27 || button === 28)
            return;
        consumeNavigation(e);
        recoverRecordFocus.current();
    };
    SP_REACT.useLayoutEffect(() => {
        const surface = recordSurface.current;
        if (!recordActive || !quickAccessVisible || !surface)
            return;
        const doc = surface.ownerDocument;
        const win = doc.defaultView;
        let stopped = false, frame, node;
        const recover = () => {
            if (stopped || frame !== undefined || !win || doc.hidden || !surface.isConnected)
                return;
            frame = win.requestAnimationFrame(() => {
                frame = undefined;
                if (stopped || doc.hidden || !surface.isConnected)
                    return;
                try {
                    // Prefer Steam's real focus tree over DOM .focus().
                    node = node ?? findRecordNode(DFL.getGamepadNavigationTrees(), surface);
                    if (node) {
                        if (!surface.classList.contains("gpfocus") && !surface.classList.contains("Focus"))
                            node.BTakeFocus();
                    }
                    else if (!surface.contains(doc.activeElement)) {
                        surface.focus({ preventScroll: true });
                    }
                }
                catch { /* Capture guard still protects navigation if a Steam API changed. */ }
            });
        };
        recoverRecordFocus.current = recover;
        const cleanup = installRecordGuard(doc, surface, (e, down) => recordEdge.current(e, down), recover);
        recover();
        return () => {
            stopped = true;
            cleanup();
            recoverRecordFocus.current = () => { };
            if (frame !== undefined)
                win?.cancelAnimationFrame(frame);
        };
    }, [recordActive, quickAccessVisible]);
    if (recordView || recordActive) {
        const recSteps = status?.recordSteps ?? [];
        const count = status?.recordCount ?? 0;
        const saved = status?.macros.find(m => m.id === status?.recordedId);
        if (!recordActive && recordingRef.current)
            recordingRef.current = false;
        return SP_JSX.jsx(SP_JSX.Fragment, { children: SP_JSX.jsxs(DFL.PanelSection, { title: "\u5B9E\u65F6\u5F55\u5236", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...block, borderLeft: `3px solid ${recordActive ? "#ff7075" : "#6fe2bc"}` }, children: [SP_JSX.jsx("div", { style: { fontSize: 19, fontWeight: 700 }, children: recordStarting ? "正在连接手柄…" : active === "countdown" ? `准备中 · ${Math.ceil(status?.countdown ?? 0)}s` : active === "recording" ? "● 正在录制" : cancelled ? "已取消" : saved ? "录制已保存" : "录制已结束" }), SP_JSX.jsx("div", { style: subtle, children: status?.source || "正在连接输入设备" }), SP_JSX.jsxs("div", { style: { fontSize: 20, marginTop: 8, fontWeight: 600 }, children: [count, " \u4E2A\u52A8\u4F5C ", active === "recording" && ` · ${((status?.recordElapsed ?? 0) / 1000).toFixed(1)}s`] })] }) }), (error || status?.error) && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: error || status?.error }) }), recordActive ? SP_JSX.jsx(Row, { children: SP_JSX.jsxs(DFL.Focusable, { ref: recordSurface, preferredFocus: true, tabIndex: 0, onButtonDown: e => { capture(e, true); recoverRecordFocus.current(); }, onButtonUp: e => { capture(e, false); recoverRecordFocus.current(); }, onOKButton: consume, onCancelButton: consume, onSecondaryButton: consume, onOptionsButton: consume, onMenuButton: consume, onGamepadDirection: consume, onGamepadBlur: () => recoverRecordFocus.current(), onActivate: consume, onCancel: consume, style: { width: "100%", ...block }, children: [SP_JSX.jsx("div", { style: subtle, children: "\u6309\u624B\u67C4\u4EFB\u610F\u652F\u6301\u7684\u6309\u952E\u3002\u4F7F\u7528\u89E6\u6478\u5C4F\u505C\u6B62\uFF0C\u6216\u540C\u65F6\u6309 L3 + R3\u3002\u5F55\u5236\u671F\u95F4\u624B\u67C4\u4E0D\u4F1A\u7528\u4E8E\u83DC\u5355\u5BFC\u822A\u3002Steam / \u5FEB\u6377\u83DC\u5355\u952E\u4ECD\u53EF\u9000\u51FA\u3002" }), SP_JSX.jsx("div", { style: { display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 5, margin: "12px 0" }, children: BTN.map(b => SP_JSX.jsx("div", { style: { padding: "7px 1px", textAlign: "center", borderRadius: 5, fontWeight: 600, background: status?.recordHeld?.includes(b) ? "#4f9e79" : "#293745", color: "white" }, children: btnLabel(b) }, b)) }), SP_JSX.jsx("div", { style: subtle, children: count === 0 ? "等待第一次按键…" : "最近录制的动作（最多 40 条）" }), SP_JSX.jsx("div", { style: { maxHeight: 240, overflowY: "auto", marginTop: 6 }, children: recSteps.slice().reverse().map((s, i) => SP_JSX.jsxs("div", { style: { display: "flex", justifyContent: "space-between", padding: "5px 0", borderBottom: "1px solid #344657", fontSize: 13 }, children: [SP_JSX.jsxs("span", { children: [count - i, ". ", stepsLabel(s)] }), SP_JSX.jsxs("span", { children: [s.delay, "ms"] })] }, count - i)) }), SP_JSX.jsxs("div", { style: { display: "flex", gap: 6, marginTop: 12 }, children: [SP_JSX.jsx("div", { role: "button", "aria-disabled": busy, onPointerUp: () => { if (!busy)
                                                void finishRecording(false); }, style: { flex: 1, padding: "11px 4px", background: "#397aa2", color: "white", border: 0, borderRadius: 6 }, children: "\u505C\u6B62\u5E76\u4FDD\u5B58" }), SP_JSX.jsx("div", { role: "button", "aria-disabled": busy, onPointerUp: () => { if (!busy)
                                                void finishRecording(true); }, style: { flex: 1, padding: "11px 4px", background: "#394857", color: "white", border: 0, borderRadius: 6 }, children: "\u53D6\u6D88\u5F55\u5236" })] })] }) }) : SP_JSX.jsxs(SP_JSX.Fragment, { children: [recSteps.slice().reverse().map((s, i) => SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...block, display: "flex", justifyContent: "space-between", width: "100%" }, children: [SP_JSX.jsxs("span", { children: [count - i, ". ", stepsLabel(s)] }), SP_JSX.jsxs("span", { children: [s.delay, " ms"] })] }) }, count - i)), saved && SP_JSX.jsx(Action, { onClick: () => { setRecordView(false); setSelected(saved.id); go("macro"); setEditor(saved); }, children: "\u7F16\u8F91\u5F55\u5236\u7ED3\u679C / \u4FEE\u6539\u5EF6\u65F6" }), SP_JSX.jsx(Action, { onClick: () => { setRecordView(false); go("macros"); }, children: "\u8FD4\u56DE\u5B8F\u5217\u8868" })] })] }) });
    }
    if (editor)
        return SP_JSX.jsx(Editor, { macro: editor, onBack: () => setEditor(null), onSaved: id => { setEditor(null); setSelected(id); go("macro"); void refresh(); } });
    const inputOptions = [option("", "自动选择（优先原生 HID）"), option("native-legion", "Legion Go S 原生 HID"), option("native-deck", "Steam Deck 原生 HID"), option("steam-menu", "Steam 菜单按键（备用录制）"), ...devices.filter(d => !d.id.startsWith("native-")).map(d => option(d.id, `${d.name} (${d.id.split("/").pop()})`))];
    const inputName = inputOptions.find(o => o.data === device)?.label ?? "自动选择";
    const allMacros = status?.macros ?? [];
    const catalogPages = Math.max(1, Math.ceil(allMacros.length / 8));
    const page = Math.min(macroPage, catalogPages - 1);
    const message = error || status?.error;
    const banner = SP_JSX.jsxs(DFL.PanelSection, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...block, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }, children: [SP_JSX.jsxs("div", { children: [SP_JSX.jsx("div", { style: { fontSize: 16, fontWeight: 700 }, children: label }), SP_JSX.jsxs("div", { style: subtle, children: [isLegion ? "Legion Go S" : "手柄宏控制器", !idle && status?.source ? ` · ${status.source}` : ""] }), !idle && status?.outputLabel && SP_JSX.jsxs("div", { style: subtle, children: ["\u8F93\u51FA\uFF1A", status.outputLabel] }), active === "playing" && SP_JSX.jsxs("div", { style: subtle, children: ["\u5F53\u524D\u6B65\u9AA4 ", status?.progress] }), active === "armed" && SP_JSX.jsx("div", { style: subtle, children: status?.backArmed ? "背键已启用" : status?.armedTrigger }), status?.backArmed && SP_JSX.jsxs("div", { style: subtle, children: ["\u6700\u8FD1\u8BC6\u522B\u80CC\u952E\uFF1A", status.backLastKey || "等待输入", status.backPlaying ? " · 正在运行 " + status.backPlaying : ""] })] }), SP_JSX.jsx("span", { style: { fontSize: 11, color: idle ? "#b6c4d1" : "#6fe2bc" }, children: idle ? "就绪" : "运行中" })] }) }), !idle && SP_JSX.jsx(Action, { disabled: busy, onClick: () => void run(() => stopCall()), children: "\u505C\u6B62 / \u89E3\u9664\u5FEB\u6377\u952E" }), message && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { fontSize: 12, color: "#ffb6b6", overflowWrap: "anywhere" }, children: message }) })] });
    const header = (back, label) => SP_JSX.jsx(Back, { onClick: () => go(back), label: label });
    if (screen === "home")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [banner, SP_JSX.jsxs(DFL.PanelSection, { children: [SP_JSX.jsx(MenuLink, { title: "\u5F55\u5236\u5B8F", subtitle: "\u8BB0\u5F55\u624B\u67C4\u6309\u952E\u548C\u5EF6\u65F6", onClick: () => go("record") }), SP_JSX.jsx(MenuLink, { title: "\u6211\u7684\u5B8F", subtitle: `${allMacros.length} 个宏 · 编辑与运行`, onClick: () => go("macros") }), SP_JSX.jsx(MenuLink, { title: "\u80CC\u952E\u7ED1\u5B9A", subtitle: `${savedBoundCount} / ${BACK_KEYS.length} 已绑定`, onClick: () => go("back") }), SP_JSX.jsx(MenuLink, { title: "\u8BBE\u7F6E", subtitle: "\u8F93\u5165\u8BBE\u5907\u3001\u8BCA\u65AD\u3001\u8F6F\u4EF6\u66F4\u65B0", onClick: () => { setSettingsParent("home"); go("settings"); } })] })] });
    if (screen === "record")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("home", "首页"), !idle && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u5F55\u5236\u5B8F", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsx("div", { style: { fontWeight: 600 }, children: inputName }), SP_JSX.jsxs("div", { style: subtle, children: [recordDelay, " \u79D2\u5012\u8BA1\u65F6 \u00B7 \u5F55\u5236\u671F\u95F4\u7559\u5728\u5F53\u524D\u754C\u9762"] })] }) }), SP_JSX.jsx(Action, { disabled: !idle || busy || !status, onClick: () => void startRecording(), children: "\u5F00\u59CB\u5F55\u5236" }), SP_JSX.jsx(MenuLink, { title: "\u5F55\u5236\u8BBE\u7F6E", subtitle: "\u66F4\u6362\u8F93\u5165\u6E90\u6216\u5012\u8BA1\u65F6", onClick: () => { setSettingsParent("record"); go("settings"); } }), idle && message && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffb6b6", fontSize: 12 }, children: message }) })] })] });
    if (screen === "macros")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("home", "首页"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: `我的宏（${allMacros.length}）`, children: [SP_JSX.jsx(Action, { disabled: !idle || busy || !status, onClick: () => { go("macro"); setEditor({ name: "新宏", steps: [] }); }, children: "\uFF0B \u65B0\u5EFA\u5B8F" }), !allMacros.length && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u8FD8\u6CA1\u6709\u5B8F\u3002\u53EF\u4EE5\u65B0\u5EFA\u6216\u5F55\u5236\u3002" }) }), !allMacros.length && SP_JSX.jsx(Action, { onClick: () => go("record"), disabled: !idle, children: "\u5F55\u5236\u5B8F" }), allMacros.slice(page * 8, (page + 1) * 8).map(m => SP_JSX.jsx(MenuLink, { title: m.name, subtitle: `${m.steps.length} 步 · ${(duration(m.steps) / 1000).toFixed(2)} s`, onClick: () => { setSelected(m.id); go("macro"); } }, m.id)), catalogPages > 1 && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: subtle, children: ["\u7B2C ", page + 1, " / ", catalogPages, " \u9875"] }) }), SP_JSX.jsx(Action, { disabled: page === 0, onClick: () => setMacroPage(page - 1), children: "\u4E0A\u4E00\u9875" }), SP_JSX.jsx(Action, { disabled: page + 1 === catalogPages, onClick: () => setMacroPage(page + 1), children: "\u4E0B\u4E00\u9875" })] })] })] });
    if (screen === "macro")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("macros", "我的宏"), (!idle || message) && banner, SP_JSX.jsx(DFL.PanelSection, { title: macro?.name ?? "宏详情", children: macro ? SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontSize: 17, fontWeight: 700 }, children: [macro.steps.length, " \u6B65 \u00B7 ", (duration(macro.steps) / 1000).toFixed(3), " s"] }), macro.steps.slice(0, 3).map((s, i) => SP_JSX.jsxs("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 5 }, children: [SP_JSX.jsx("span", { children: stepsLabel(s) }), SP_JSX.jsxs("span", { children: [s.delay, " ms"] })] }, i)), macro.steps.length > 3 && SP_JSX.jsxs("div", { style: subtle, children: ["\u8FD8\u6709 ", macro.steps.length - 3, " \u6B65"] })] }) }), SP_JSX.jsx(MenuLink, { title: "\u7F16\u8F91\u6309\u952E\u4E0E\u5EF6\u65F6", subtitle: "\u9010\u6B65\u4FEE\u6539\u52A8\u4F5C\u3001\u6309\u4F4F\u65F6\u95F4\u4E0E\u95F4\u9694", disabled: !idle || busy, onClick: () => setEditor(macro) }), SP_JSX.jsx(MenuLink, { title: "\u8FD0\u884C\u4E0E\u89E6\u53D1", subtitle: "\u76F4\u63A5\u56DE\u653E\u3001\u7EC4\u5408\u952E\u3001\u5FAA\u73AF", disabled: !macro.steps.length, onClick: () => go("play") }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => setEditor({ name: macro.name + " 副本", steps: macro.steps }), children: "\u590D\u5236\u5B8F" }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => setConfirmDelete(true), children: "\u5220\u9664\u5B8F" }), confirmDelete && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(Action, { disabled: busy || !idle, onClick: async () => { setConfirmDelete(false); setBusy(true); try {
                                            const r = await deleteCall(macro.id);
                                            if (!r.ok)
                                                throw new Error(r.error || "删除失败");
                                            await refresh();
                                            go("macros");
                                        }
                                        catch (e) {
                                            setError(String(e));
                                        }
                                        finally {
                                            setBusy(false);
                                        } }, children: ["\u786E\u8BA4\u5220\u9664\u300C", macro.name, "\u300D"] }), SP_JSX.jsx(Action, { onClick: () => setConfirmDelete(false), children: "\u53D6\u6D88\u5220\u9664" })] })] }) : SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u672A\u9009\u62E9\u5B8F\uFF0C\u8BF7\u8FD4\u56DE\u5B8F\u5217\u8868\u3002" }) }) })] });
    if (screen === "play")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("macro", "宏详情"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u8FD0\u884C\u4E0E\u89E6\u53D1", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: block, children: macro?.name ?? "未选择宏" }) }), SP_JSX.jsx(NumberEntry, { label: "\u5FAA\u73AF\u6B21\u6570\uFF080 = \u65E0\u9650\uFF09", value: repeats, set: setRepeats, max: 100, disabled: !idle }), SP_JSX.jsx(NumberEntry, { label: "\u5FAA\u73AF\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09", value: gap, set: setGap, max: 60000, disabled: !idle }), SP_JSX.jsx(Action, { disabled: !idle || !macro?.steps.length || busy, onClick: () => void run(() => playCall(device === "steam-menu" ? "" : device, selected, repeats, gap), true), children: "3 \u79D2\u540E\u76F4\u63A5\u56DE\u653E" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u6E38\u620F\u5185\u89E6\u53D1\u7EC4\u5408\u952E", disabled: !idle, selectedOption: trigger, rgOptions: TRIG.map(t => option(t)), onChange: x => setTrigger(x.data) }) }), SP_JSX.jsx(Action, { disabled: !idle || !macro?.steps.length || busy || device === "steam-menu", onClick: () => void run(() => armCall(device, selected, trigger, repeats, gap), true), children: "\u542F\u7528\u5FEB\u6377\u952E" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "L3 + R3 \u505C\u6B62\u6216\u89E3\u9664\u3002\u627E\u4E0D\u5230\u5B9E\u4F53\u8F93\u5165\u65F6\uFF0C\u4EC5\u5141\u8BB8\u81EA\u52A8\u6A21\u5F0F\u4E0B\u6700\u591A 60 \u79D2\u7684\u6709\u9650\u76F4\u63A5\u56DE\u653E\u3002" }) })] })] });
    if (screen === "back")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("home", "首页"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: isLegion ? "Legion Go S 背键" : "Steam Deck 背键", children: [BACK_KEYS.map(k => {
                            const b = bindings[k], m = allMacros.find(x => x.id === b?.macroId);
                            return SP_JSX.jsx(MenuLink, { title: k, subtitle: m ? `${m.name} · ${b ? MODES[modeOf(b)] : ""}` : "未绑定", disabled: !idle || busy || !status, onClick: () => { setBindingKey(k); setBindingNotice(""); go("binding"); } }, k);
                        }), bindingsDirty && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { ...subtle, color: "#ffd595" }, children: "\u6709\u672A\u4FDD\u5B58\u7684\u7ED1\u5B9A\u4FEE\u6539" }) }), SP_JSX.jsx(Action, { disabled: !idle || busy || !status || !bindingsDirty, onClick: () => void saveBinding(), children: "\u4FDD\u5B58\u7ED1\u5B9A" }), SP_JSX.jsx(Action, { disabled: !idle || busy || boundCount === 0, onClick: () => void saveBinding(true), children: "\u4FDD\u5B58\u5E76\u542F\u7528\u80CC\u952E" }), bindingNotice && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#6fe2bc" }, children: bindingNotice }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u542F\u7528\u540E\u81EA\u884C\u8FD4\u56DE\u6E38\u620F\u3002L3 + R3 \u505C\u6B62\u5168\u90E8\u3002\u91CD\u542F\u540E\u9700\u91CD\u65B0\u542F\u7528\u3002" }) })] })] });
    if (screen === "binding")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("back", "背键绑定"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: `配置 ${chosenBindingKey}`, children: [SP_JSX.jsx(MenuLink, { title: "\u5173\u8054\u5B8F", subtitle: allMacros.find(m => m.id === binding.macroId)?.name ?? "未绑定 · 点击选择", disabled: !idle || busy, onClick: () => { setPickPage(0); go("pickMacro"); } }), binding.macroId && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { fontSize: 15, fontWeight: 600 }, children: "\u89E6\u53D1\u65B9\u5F0F" }) }), Object.keys(MODES).map(mode => SP_JSX.jsxs(Action, { disabled: !idle || busy, onClick: () => changeBinding(chosenBindingKey, { mode, repeats: mode === "once" ? 1 : 0 }), children: [modeOf(binding) === mode ? "✓ " : "", MODES[mode]] }, mode)), modeOf(binding) !== "once" && SP_JSX.jsx(NumberEntry, { label: "\u6BCF\u8F6E\u5FAA\u73AF\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09", value: binding.gap, set: n => changeBinding(chosenBindingKey, { gap: n }), max: 60000, disabled: !idle || busy })] }), bindingNotice && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#6fe2bc" }, children: bindingNotice }) }), SP_JSX.jsx(Action, { disabled: !idle || busy || !status, onClick: () => void saveBinding(), children: "\u4FDD\u5B58\u7ED1\u5B9A" }), SP_JSX.jsx(Action, { disabled: !idle || busy || !binding.macroId, onClick: () => void saveBinding(true), children: "\u4FDD\u5B58\u5E76\u542F\u7528\u80CC\u952E" }), SP_JSX.jsx(Action, { onClick: () => go("back"), children: "\u8FD4\u56DE\u80CC\u952E\u5217\u8868" })] })] });
    if (screen === "pickMacro") {
        const available = allMacros.filter(m => m.steps.length > 0);
        const pages = Math.max(1, Math.ceil(available.length / 8));
        const p = Math.min(pickPage, pages - 1);
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("binding", "配置背键"), SP_JSX.jsxs(DFL.PanelSection, { title: `选择 ${chosenBindingKey} 的宏`, children: [SP_JSX.jsx(Action, { onClick: () => { changeBinding(chosenBindingKey, { macroId: "" }); setBindingNotice(""); go("binding"); }, children: "\u4E0D\u7ED1\u5B9A" }), available.slice(p * 8, (p + 1) * 8).map(m => SP_JSX.jsx(MenuLink, { title: (binding.macroId === m.id ? "✓ " : "") + m.name, subtitle: `${m.steps.length} 步 · ${(duration(m.steps) / 1000).toFixed(2)} s`, onClick: () => { changeBinding(chosenBindingKey, { macroId: m.id }); setBindingNotice(""); go("binding"); } }, m.id)), !available.length && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u8BF7\u5148\u5F55\u5236\u6216\u521B\u5EFA\u4E00\u4E2A\u975E\u7A7A\u5B8F\u3002" }) }), pages > 1 && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { disabled: p === 0, onClick: () => setPickPage(p - 1), children: "\u4E0A\u4E00\u9875" }), SP_JSX.jsx(Action, { disabled: p + 1 >= pages, onClick: () => setPickPage(p + 1), children: "\u4E0B\u4E00\u9875" })] })] })] });
    }
    if (screen === "settings")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header(settingsParent, settingsParent === "record" ? "录制宏" : "首页"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u8F93\u5165\u4E0E\u5F55\u5236", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u8F93\u5165\u624B\u67C4", disabled: !idle || busy, selectedOption: device, rgOptions: inputOptions, onChange: x => setDevice(x.data) }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u5F55\u5236\u5012\u8BA1\u65F6", disabled: !idle || busy, selectedOption: recordDelay, rgOptions: [3, 5, 10].map(n => option(n, `${n} 秒`)), onChange: x => setRecordDelay(x.data) }) }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void scan(), children: "\u5237\u65B0\u8F93\u5165\u8BBE\u5907" }), SP_JSX.jsx(MenuLink, { title: "\u5B8F\u8F93\u51FA\u65B9\u5F0F", subtitle: status?.outputMode === "virtual" ? "独立虚拟手柄（兼容）" : "合并到游戏现有手柄", onClick: () => { go("output"); void scanOutputs(); } }), SP_JSX.jsx(MenuLink, { title: "\u8BBE\u5907\u8BCA\u65AD", subtitle: "\u67E5\u770B\u9A71\u52A8\u3001\u8282\u70B9\u548C\u6743\u9650", onClick: () => go("diagnostics") })] }), SP_JSX.jsx(DFL.PanelSection, { title: "\u8F6F\u4EF6", children: SP_JSX.jsx(MenuLink, { title: "\u8F6F\u4EF6\u66F4\u65B0", subtitle: `当前版本 v${VERSION}`, onClick: () => go("update") }) })] });
    if (screen === "output")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("settings", "设置"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u5B8F\u8F93\u51FA\u65B9\u5F0F", children: [SP_JSX.jsxs(Action, { disabled: !idle || busy || !status, onClick: () => void changeOutput("merged"), children: [status?.outputMode !== "virtual" ? "✓ " : "", "\u5408\u5E76\u8F93\u51FA\uFF08\u4F18\u5148\uFF09"] }), SP_JSX.jsxs(Action, { disabled: !idle || busy || !status, onClick: () => void changeOutput("virtual"), children: [status?.outputMode === "virtual" ? "✓ " : "", "\u72EC\u7ACB\u865A\u62DF\u624B\u67C4\uFF08\u517C\u5BB9\uFF09"] }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u5408\u5E76\u6A21\u5F0F\u5C06\u5B8F\u5199\u5165 Steam Input \u5DF2\u6709\u7684\u6E38\u620F\u624B\u67C4\uFF0C\u4E0D\u521B\u5EFA\u7B2C\u4E8C\u4E2A\u624B\u67C4\u3002\u8BF7\u5148\u6253\u5F00\u672C\u5730\u6E38\u620F\uFF0C\u5FC5\u8981\u65F6\u542F\u7528 Steam Input\u3002\u4E0D\u540C\u6E38\u620F\u7684\u9A71\u52A8\u548C\u6620\u5C04\u517C\u5BB9\u6027\u53EF\u80FD\u4E0D\u540C\u3002" }) }), status?.outputMode !== "virtual" && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void scanOutputs(), children: "\u5237\u65B0\u6E38\u620F\u8F93\u51FA\u8BBE\u5907" }), SP_JSX.jsxs(Action, { disabled: !idle || busy, onClick: () => void changeOutput("merged", ""), children: [!status?.outputTarget ? "✓ " : "", "\u81EA\u52A8\u9009\u62E9\uFF08\u4EC5\u4E00\u4E2A\u5019\u9009\uFF09"] }), outputDevices.map(d => SP_JSX.jsxs(Action, { disabled: !idle || busy, onClick: () => void changeOutput("merged", d.name), children: [status?.outputTarget === d.name ? "✓ " : "", d.name, " \u00B7 ", d.id.split("/").pop()] }, d.id)), !outputDevices.length && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u6682\u65E0\u53EF\u5408\u5E76\u624B\u67C4\u3002\u8FD0\u884C\u6E38\u620F\u540E\u5237\u65B0\uFF1B\u82E5\u4ECD\u627E\u4E0D\u5230\uFF0C\u53EF\u5207\u6362\u517C\u5BB9\u6A21\u5F0F\u3002" }) })] })] })] });
    if (screen === "diagnostics")
        return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("settings", "设置"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u8F93\u5165\u8BBE\u5907\u8BCA\u65AD", children: [SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void diagnose(), children: busy ? "检查中…" : "检查设备" }), diagnostics && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...block, overflowWrap: "anywhere" }, children: [SP_JSX.jsx("div", { style: { fontWeight: 700 }, children: diagnostics.native }), SP_JSX.jsxs("div", { style: subtle, children: ["HID \u8282\u70B9\uFF1A", diagnostics.paths.join("、") || "未找到"] }), SP_JSX.jsxs("div", { style: subtle, children: ["\u7CFB\u7EDF HID\uFF1A", diagnostics.hidNodes?.join("、") || "无"] }), SP_JSX.jsxs("div", { style: subtle, children: ["\u7CFB\u7EDF event\uFF1A", diagnostics.eventNodes?.join("、") || "无"] }), SP_JSX.jsxs("div", { style: subtle, children: ["evdev\uFF1A", diagnostics.evdev.join("、") || "未找到"] }), SP_JSX.jsxs("div", { style: subtle, children: ["Root\uFF1A", diagnostics.root ? "是" : "否", "\uFF08UID ", diagnostics.uid, "\uFF09 \u00B7 /dev/uinput\uFF1A", diagnostics.uinput ? "存在" : "不存在"] })] }) })] })] });
    return SP_JSX.jsxs(SP_JSX.Fragment, { children: [header("settings", "设置"), (!idle || message) && banner, SP_JSX.jsxs(DFL.PanelSection, { title: "\u8F6F\u4EF6\u66F4\u65B0", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontSize: 20, fontWeight: 700 }, children: ["v", VERSION] }), SP_JSX.jsx("div", { style: subtle, children: updateInfo ? (updateInfo.available ? `发现新版本 v${updateInfo.latest}` : "已是最新版本") : "当前安装版本" })] }) }), SP_JSX.jsx(Action, { disabled: busy || !idle, onClick: () => void checkUpdate(), children: busy ? "处理中…" : "检查更新" }), updateInfo?.available && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(Action, { disabled: busy || !idle || !canInstallUpdate(), onClick: () => void installUpdate(), children: ["\u66F4\u65B0\u5230 v", updateInfo.latest] }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "Decky \u5C06\u663E\u793A\u5B89\u88C5\u786E\u8BA4\uFF0C\u5E76\u9A8C\u8BC1\u4E0B\u8F7D\u5305\u7684 SHA-256\uFF1B\u786E\u8BA4\u540E\u66F4\u65B0\u5E76\u91CD\u65B0\u52A0\u8F7D\u63D2\u4EF6\u3002" }) })] }), (!canInstallUpdate() || error) && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...subtle, overflowWrap: "anywhere" }, children: ["\u5982\u679C\u63D2\u4EF6\u5185\u66F4\u65B0\u4E0D\u53EF\u7528\uFF0C\u53EF\u5728 Decky \u4E2D\u4F7F\u7528\u539F\u5B89\u88C5\u5730\u5740\uFF1A", LATEST_URL] }) })] })] });
}
var index = definePlugin(() => ({
    name: "DeckMacro",
    titleView: SP_JSX.jsx("div", { style: { fontWeight: 700, letterSpacing: 0.3 }, children: "DeckMacro" }),
    icon: SP_JSX.jsxs("svg", { width: "22", height: "22", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", strokeLinecap: "round", strokeLinejoin: "round", children: [SP_JSX.jsx("path", { d: "M5 8h14c2 0 3 2 3 4l1 4c.4 2-2 3-3 2l-4-3H8l-4 3c-1 1-3.4 0-3-2l1-4c0-2 1-4 3-4Z" }), SP_JSX.jsx("path", { d: "M7 10v5m-2.5-2.5h5M15 11h.01M18 14h.01M10 5h4" })] }),
    content: SP_JSX.jsx(Content, {}),
    onDismount() { void stopCall().catch(() => { }); }
}));

export { index as default };
//# sourceMappingURL=index.js.map
