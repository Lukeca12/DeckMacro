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
const definePlugin = (fn) => {
    return (...args) => {
        return fn(...args);
    };
};

const BACK_KEYS = ["L4", "L5", "R4", "R5"];
const blankBinding = () => ({ macroId: "", repeats: 1, gap: 250 });
const stateCall = callable("state");
const devicesCall = callable("devices");
const diagnosticsCall = callable("input_diagnostics");
const saveCall = callable("save_macro");
const deleteCall = callable("delete_macro");
const recordCall = callable("start_record");
const armCall = callable("arm_macro");
const saveBackCall = callable("save_back_bindings");
const armBackCall = callable("arm_back");
const playCall = callable("play_macro");
const stopCall = callable("stop");
const BTN = ["A", "B", "X", "Y", "L1", "R1", "L2", "R2", "L3", "R3", "View", "Menu", "Up", "Down", "Left", "Right"];
const TRIG = ["L1+R1", "View+Menu", "L1+Y", "R1+X", "L3+Y"];
const DISPLAY = { Up: "↑", Down: "↓", Left: "←", Right: "→", View: "View", Menu: "Menu" };
const btnLabel = (b) => DISPLAY[b] || b;
const duration = (s) => s.reduce((n, x) => n + x.delay + (x.action === "tap" ? (x.hold ?? 80) : 0), 0);
const blank = () => ({ button: "A", action: "tap", delay: 100, hold: 80 });
const stepsLabel = (s) => s.action === "wait" ? "等待" :
    `${btnLabel(s.button)} ${s.action === "tap" ? `触发 · 按住 ${s.hold ?? 80} ms` : s.action === "down" ? "按下" : "松开"}`;
const option = (v, label) => ({ data: v, label: label ?? String(v) });
const toast = (body) => toaster.toast({ title: "DeckMacro", body });
const block = { padding: "9px 10px", borderRadius: 7, background: "#172331", color: "#dfe8f1" };
const subtle = { color: "#b6c4d1", fontSize: 12, lineHeight: 1.5 };
const pill = { fontSize: 11, color: "#9bd2ff", textTransform: "uppercase", letterSpacing: 0.8 };
const num = (x) => /^\d+$/.test(x) ? Number(x) : NaN;
function Row({ children }) { return SP_JSX.jsx(DFL.PanelSectionRow, { children: children }); }
function Action({ children, onClick, disabled = false }) {
    return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.ButtonItem, { layout: "below", onClick: onClick, disabled: disabled, children: children }) });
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
    const [busy, setBusy] = SP_REACT.useState(false);
    const [discard, setDiscard] = SP_REACT.useState(false);
    const [error, setError] = SP_REACT.useState("");
    const dirty = JSON.stringify(draft) !== JSON.stringify(macro);
    const current = draft.steps[selected];
    const pageSize = 6;
    const page = Math.floor(selected / pageSize);
    const pages = Math.max(1, Math.ceil(draft.steps.length / pageSize));
    const update = (patch) => setDraft(d => ({ ...d, steps: d.steps.map((s, i) => i === selected ? { ...s, ...patch } : s) }));
    const setSteps = (steps) => setDraft(d => ({ ...d, steps }));
    function insert(where, s) {
        const at = draft.steps.length === 0 ? 0 : selected + (where === "after" ? 1 : 0);
        const next = [...draft.steps];
        next.splice(at, 0, s);
        setSteps(next);
        setSelected(at);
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
    const held = new Set();
    for (const s of draft.steps) {
        if (s.action === "down")
            held.add(s.button);
        else if (s.action === "up")
            held.delete(s.button);
    }
    return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(DFL.PanelSection, { title: "\u5B8F\u7F16\u8F91\u5668", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontSize: 20, fontWeight: 700 }, children: [draft.steps.length, " \u6B65 \u00B7 ", (duration(draft.steps) / 1000).toFixed(3), " s"] }), SP_JSX.jsxs("div", { style: subtle, children: [dirty || !macro.id ? "尚未保存" : "已保存", " \u00B7 \u5EF6\u65F6\u6307\u52A8\u4F5C\u524D\u7B49\u5F85\u65F6\u95F4\uFF1B\u89E6\u53D1\u4F1A\u81EA\u52A8\u6309\u4E0B\u518D\u677E\u5F00"] })] }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.TextField, { label: "\u5B8F\u540D\u79F0", value: draft.name, onChange: e => { const name = e.currentTarget.value; setDraft(d => ({ ...d, name })); } }) }), held.size > 0 && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...subtle, color: "#ffd595" }, children: ["\u672B\u5C3E\u4ECD\u6309\u4F4F\uFF1A", [...held].map(btnLabel).join("、"), "\u3002\u56DE\u653E\u7ED3\u675F\u4F1A\u81EA\u52A8\u677E\u5F00\u3002"] }) }), error && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { color: "#ffaaaa" }, children: error }) }), SP_JSX.jsx(Action, { onClick: save, disabled: busy || !draft.name.trim() || draft.steps.length > 6000, children: "\u4FDD\u5B58\u5E76\u8FD4\u56DE" }), SP_JSX.jsx(Action, { onClick: () => dirty ? setDiscard(true) : onBack(), disabled: busy, children: "\u8FD4\u56DE" }), discard && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { onClick: onBack, children: "\u653E\u5F03\u672A\u4FDD\u5B58\u7684\u4FEE\u6539" }), SP_JSX.jsx(Action, { onClick: () => setDiscard(false), children: "\u7EE7\u7EED\u7F16\u8F91" })] })] }), SP_JSX.jsxs(DFL.PanelSection, { title: `动作时间线 · ${page + 1}/${pages}`, children: [!current && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u7A7A\u5B8F\u3002\u53EF\u4EE5\u63D2\u5165\u4E00\u4E2A\u6309\u952E\u6216\u7B49\u5F85\u52A8\u4F5C\u3002" }) }), draft.steps.slice(page * pageSize, (page + 1) * pageSize).map((s, i) => {
                        const idx = page * pageSize + i;
                        return SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.ButtonItem, { layout: "below", onClick: () => setSelected(idx), children: SP_JSX.jsxs("div", { style: { display: "flex", alignItems: "center", gap: 8, textAlign: "left", width: "100%", color: idx === selected ? "#a0d9ff" : "white" }, children: [SP_JSX.jsxs("div", { style: { width: 28, fontSize: 12 }, children: [idx === selected ? "▶ " : "", idx + 1] }), SP_JSX.jsx("div", { style: { flex: 1, fontWeight: 600 }, children: stepsLabel(s) }), SP_JSX.jsxs("div", { style: { fontVariantNumeric: "tabular-nums", fontSize: 12 }, children: [s.delay, " ms"] })] }) }) }, idx);
                    }), pages > 1 && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Action, { onClick: () => setSelected(Math.max(0, (page - 1) * pageSize)), disabled: page === 0, children: "\u4E0A\u4E00\u9875" }), SP_JSX.jsx(Action, { onClick: () => setSelected(Math.min(draft.steps.length - 1, (page + 1) * pageSize)), disabled: page + 1 >= pages, children: "\u4E0B\u4E00\u9875" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u8DF3\u5230\u6B65\u9AA4", selectedOption: selected, rgOptions: draft.steps.map((s, i) => option(i, `${i + 1}. ${stepsLabel(s)} · ${s.delay} ms`)), onChange: x => setSelected(x.data) }) })] })] }), current && SP_JSX.jsxs(DFL.PanelSection, { title: `编辑步骤 ${selected + 1}`, children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u52A8\u4F5C", selectedOption: current.action, rgOptions: [option("tap", "触发（按下再松开）"), option("down", "按下"), option("up", "松开"), option("wait", "仅等待")], onChange: x => update({ action: x.data, ...(x.data === "tap" ? { hold: current.hold ?? 80 } : {}) }) }) }), current.action !== "wait" && SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u6309\u952E", selectedOption: current.button, rgOptions: BTN.map(b => option(b, btnLabel(b))), onChange: x => update({ button: x.data }) }) }), SP_JSX.jsx(NumberEntry, { label: "\u52A8\u4F5C\u524D\u5EF6\u65F6\uFF08\u6BEB\u79D2\uFF09", value: current.delay, set: n => update({ delay: n }), max: 600000 }), current.action === "tap" && SP_JSX.jsx(NumberEntry, { label: "\u89E6\u53D1\u6309\u4F4F\u65F6\u95F4\uFF08\u6BEB\u79D2\uFF09", value: current.hold ?? 80, set: n => update({ hold: n }), min: 1, max: 600000 }, selected), SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.max(0, current.delay - 10) }), children: "\u5EF6\u65F6 \u221210 ms" }), SP_JSX.jsx(Action, { onClick: () => update({ delay: Math.min(600000, current.delay + 10) }), children: "\u5EF6\u65F6 +10 ms" }), SP_JSX.jsx(Action, { onClick: () => swap(selected - 1), disabled: selected === 0, children: "\u5411\u524D\u79FB\u52A8\u4E00\u6B65" }), SP_JSX.jsx(Action, { onClick: () => swap(selected + 1), disabled: selected === draft.steps.length - 1, children: "\u5411\u540E\u79FB\u52A8\u4E00\u6B65" }), SP_JSX.jsx(Action, { onClick: () => insert("after", { ...current }), disabled: draft.steps.length >= 6000, children: "\u590D\u5236\u5F53\u524D\u6B65\u9AA4" }), SP_JSX.jsx(Action, { onClick: remove, children: "\u5220\u9664\u5F53\u524D\u6B65\u9AA4" })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u63D2\u5165\u52A8\u4F5C", children: [SP_JSX.jsx(Action, { onClick: () => insert("before", blank()), disabled: draft.steps.length >= 6000, children: "\u5728\u5F53\u524D\u6B65\u9AA4\u524D\u63D2\u5165" }), SP_JSX.jsx(Action, { onClick: () => insert("after", blank()), disabled: draft.steps.length >= 6000, children: "\u5728\u5F53\u524D\u6B65\u9AA4\u540E\u63D2\u5165" }), SP_JSX.jsx(Action, { onClick: () => insert("after", { button: current?.button ?? "A", action: "tap", delay: 100, hold: 80 }), disabled: draft.steps.length >= 6000, children: "\u6DFB\u52A0\u89E6\u53D1\uFF08\u6309\u4E0B\u518D\u677E\u5F00\uFF09" }), SP_JSX.jsx(Action, { onClick: () => insert("after", { button: "A", action: "wait", delay: 1000 }), disabled: draft.steps.length >= 6000, children: "\u63D2\u5165\u7B49\u5F85 1000 ms" })] })] });
}
function Content() {
    const [status, setStatus] = SP_REACT.useState(null);
    const [devices, setDevices] = SP_REACT.useState([]);
    const [diagnostics, setDiagnostics] = SP_REACT.useState(null);
    const [device, setDevice] = SP_REACT.useState("");
    const [selected, setSelected] = SP_REACT.useState("");
    const [editor, setEditor] = SP_REACT.useState(null);
    const [trigger, setTrigger] = SP_REACT.useState("L1+R1");
    const [bindings, setBindings] = SP_REACT.useState({});
    const [bindingKey, setBindingKey] = SP_REACT.useState("L4");
    const bindingsLoaded = SP_REACT.useRef(false);
    const [repeats, setRepeats] = SP_REACT.useState(1);
    const [gap, setGap] = SP_REACT.useState(250);
    const [recordDelay, setRecordDelay] = SP_REACT.useState(3);
    const [error, setError] = SP_REACT.useState("");
    const [busy, setBusy] = SP_REACT.useState(false);
    const [confirmDelete, setConfirmDelete] = SP_REACT.useState(false);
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
            setDevice(prev => ds.some(d => d.id === prev) ? prev : "");
        }
        catch (e) {
            if (isMounted.current)
                setError(String(e));
        }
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
        let checking = false;
        const timer = window.setInterval(async () => { if (checking)
            return; checking = true; try {
            await refresh();
        }
        finally {
            checking = false;
        } }, 1000);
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
    const binding = bindings[bindingKey] ?? blankBinding();
    const boundCount = BACK_KEYS.filter(k => bindings[k]?.macroId).length;
    const cleanBindings = Object.fromEntries(BACK_KEYS.filter(k => bindings[k]?.macroId).map(k => [k, bindings[k]]));
    const changeBinding = (key, patch) => setBindings(old => {
        const next = { ...(old[key] ?? blankBinding()), ...patch };
        const out = { ...old };
        if (!next.macroId)
            delete out[key];
        else
            out[key] = next;
        return out;
    });
    const label = { idle: "待机", countdown: "准备录制", recording: "录制中", armed: "快捷键已启用", playing: "回放中" }[active];
    if (editor)
        return SP_JSX.jsx(Editor, { macro: editor, onBack: () => setEditor(null), onSaved: id => { setEditor(null); setSelected(id); void refresh(); } });
    return SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(DFL.PanelSection, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: { ...block, borderLeft: `3px solid ${idle ? "#6d879d" : active === "recording" ? "#fa7378" : "#6fe2bc"}` }, children: [SP_JSX.jsx("div", { style: pill, children: "DeckMacro \u00B7 v0.2.2" }), SP_JSX.jsx("div", { style: { fontSize: 19, fontWeight: 700, marginTop: 5 }, children: label }), active === "countdown" && SP_JSX.jsxs("div", { children: ["\u7EA6 ", status?.countdown, " \u79D2\u540E\u5F00\u59CB"] }), active === "recording" && SP_JSX.jsxs("div", { children: [status?.recordCount, " \u4E2A\u52A8\u4F5C \u00B7 L3 + R3 \u505C\u6B62\u4FDD\u5B58"] }), active === "armed" && SP_JSX.jsxs("div", { children: [status?.backArmed ? "背键绑定已启用" : status?.armedTrigger + " 触发", " \u00B7 L3 + R3 \u89E3\u9664"] }), active === "playing" && SP_JSX.jsxs("div", { children: [status?.backPlaying ? status.backPlaying + " · " : "", "\u5F53\u524D\u6B65\u9AA4 ", status?.progress, " \u00B7 L3 + R3 \u505C\u6B62"] }), SP_JSX.jsx("div", { style: subtle, children: status?.source || "未选择输入设备" })] }) }), (error || status?.error) && SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: { fontSize: 12, color: "#ffb6b6" }, children: error || status?.error }) }), !idle && SP_JSX.jsx(Action, { disabled: busy, onClick: () => void run(() => stopCall()), children: active === "recording" ? "停止录制并保存" : "停止 / 解除快捷键" })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u56DB\u4E2A\u80CC\u952E\u7ED1\u5B9A", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsxs("div", { style: { fontWeight: 700, fontSize: 15 }, children: [boundCount, " / 4 \u5DF2\u5206\u914D"] }), SP_JSX.jsx("div", { style: subtle, children: "\u9009\u62E9\u5404\u80CC\u952E\u5BF9\u5E94\u7684\u5B8F\uFF0C\u4FDD\u5B58\u540E\u542F\u7528\u3002\u76F4\u63A5\u76D1\u542C Steam Deck \u539F\u751F\u6309\u94AE\uFF0C\u65E0\u9700 Steam Input \u91CD\u6620\u5C04\u3002" })] }) }), BACK_KEYS.map(k => SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: k, description: bindings[k]?.macroId ? `循环 ${bindings[k]?.repeats === 0 ? "无限" : bindings[k]?.repeats} 次 · 间隔 ${bindings[k]?.gap} ms` : "未绑定", disabled: !idle || busy || !status, selectedOption: bindings[k]?.macroId ?? "", rgOptions: [option("", "不绑定"), ...(status?.macros ?? []).filter(m => m.steps.length > 0).map(m => option(m.id, m.name))], onChange: v => changeBinding(k, { macroId: v.data }) }) }, k)), boundCount > 0 && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u7F16\u8F91\u54EA\u4E2A\u80CC\u952E\u7684\u56DE\u653E\u53C2\u6570", disabled: !idle || busy, selectedOption: bindingKey, rgOptions: BACK_KEYS.map(k => option(k)), onChange: v => setBindingKey(v.data) }) }), SP_JSX.jsx(NumberEntry, { label: bindingKey + " 循环（0 = 无限）", value: binding.repeats, set: n => changeBinding(bindingKey, { repeats: n }), max: 100, disabled: !idle || !binding.macroId }), SP_JSX.jsx(NumberEntry, { label: bindingKey + " 循环间隔（毫秒）", value: binding.gap, set: n => changeBinding(bindingKey, { gap: n }), max: 60000, disabled: !idle || !binding.macroId })] }), SP_JSX.jsx(Action, { disabled: !idle || busy || !status, onClick: () => void run(() => saveBackCall(cleanBindings)), children: "\u4FDD\u5B58\u56DB\u4E2A\u80CC\u952E\u914D\u7F6E" }), SP_JSX.jsx(Action, { disabled: !idle || busy || boundCount === 0, onClick: () => void run(() => armBackCall(cleanBindings), true), children: "\u4FDD\u5B58\u5E76\u542F\u7528\u80CC\u952E" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u518D\u6B21\u6309\u540C\u4E00\u80CC\u952E\u53EF\u505C\u6B62\u5F53\u524D\u5B8F\uFF1B\u6309\u53E6\u4E00\u4E2A\u5DF2\u7ED1\u5B9A\u7684\u80CC\u952E\u4F1A\u5B89\u5168\u5207\u6362\u3002L3 + R3 \u505C\u6B62\u5168\u90E8\u5E76\u89E3\u9664\u3002\u914D\u7F6E\u4F1A\u4FDD\u5B58\uFF0C\u4F46\u91CD\u542F\u540E\u9700\u91CD\u65B0\u542F\u7528\u3002" }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u5982\u6E38\u620F\u672C\u8EAB\u7ED9\u80CC\u952E\u5206\u914D\u4E86\u52A8\u4F5C\uFF0C\u5EFA\u8BAE\u5148\u5728 Steam Input \u4E2D\u53D6\u6D88\u8FD9\u4E9B\u80CC\u952E\u7684\u6E38\u620F\u6620\u5C04\uFF0C\u907F\u514D\u540C\u65F6\u6267\u884C\u539F\u52A8\u4F5C\u3002" }) })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u6211\u7684\u5B8F", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u5F53\u524D\u5B8F", disabled: !idle || !status?.macros.length, selectedOption: selected, rgOptions: (status?.macros ?? []).map(m => option(m.id, `${m.name} · ${m.steps.length}步`)), strDefaultLabel: "\u6682\u65E0\u5B8F", onChange: x => { setSelected(x.data); setConfirmDelete(false); } }) }), macro && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsx("div", { style: { fontWeight: 600 }, children: macro.name }), SP_JSX.jsxs("div", { style: subtle, children: [macro.steps.length, " \u6B65 \u00B7 ", (duration(macro.steps) / 1000).toFixed(3), " s"] }), macro.steps.slice(0, 4).map((s, i) => SP_JSX.jsxs("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 5 }, children: [SP_JSX.jsx("span", { children: stepsLabel(s) }), SP_JSX.jsxs("span", { children: [s.delay, " ms"] })] }, i)), macro.steps.length > 4 && SP_JSX.jsxs("div", { style: subtle, children: ["\u8FD8\u6709 ", macro.steps.length - 4, " \u6B65\u2026"] })] }) }), SP_JSX.jsx(Action, { disabled: !idle || !macro || busy, onClick: () => macro && setEditor(macro), children: "\u7F16\u8F91\u5F53\u524D\u5B8F" }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => setEditor({ name: "新宏", steps: [] }), children: "\u65B0\u5EFA\u7A7A\u767D\u5B8F" }), SP_JSX.jsx(Action, { disabled: !idle || !macro || busy, onClick: () => macro && setEditor({ name: macro.name + " 副本", steps: macro.steps }), children: "\u590D\u5236\u5F53\u524D\u5B8F" }), SP_JSX.jsx(Action, { disabled: !idle || !macro || busy, onClick: () => setConfirmDelete(true), children: "\u5220\u9664\u5F53\u524D\u5B8F" }), confirmDelete && macro && SP_JSX.jsxs(SP_JSX.Fragment, { children: [SP_JSX.jsxs(Action, { disabled: busy || !idle, onClick: () => { setConfirmDelete(false); void run(() => deleteCall(macro.id)); }, children: ["\u786E\u8BA4\u5220\u9664\u300C", macro.name, "\u300D"] }), SP_JSX.jsx(Action, { onClick: () => setConfirmDelete(false), children: "\u53D6\u6D88\u5220\u9664" })] })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u5F55\u5236", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u8F93\u5165\u624B\u67C4", disabled: !idle || busy, selectedOption: device, rgOptions: [option("", "自动选择（优先原生 HID）"), option("native-deck", "Steam Deck 原生 HID"), ...devices.filter(d => d.id !== "native-deck").map(d => option(d.id, `${d.name} (${d.id.split("/").pop()})`))], onChange: x => setDevice(x.data) }) }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void scan(), children: "\u5237\u65B0\u8F93\u5165\u8BBE\u5907" }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void diagnose(), children: "\u8F93\u5165\u8BBE\u5907\u8BCA\u65AD" }), diagnostics && SP_JSX.jsx(Row, { children: SP_JSX.jsxs("div", { style: block, children: [SP_JSX.jsx("div", { style: { fontWeight: 700, marginBottom: 3 }, children: "\u8BCA\u65AD\u7ED3\u679C" }), SP_JSX.jsx("div", { style: subtle, children: diagnostics.native }), SP_JSX.jsxs("div", { style: subtle, children: ["HID \u8282\u70B9\uFF1A", diagnostics.paths.length ? diagnostics.paths.join("、") : "未找到"] }), SP_JSX.jsxs("div", { style: subtle, children: ["\u7CFB\u7EDF HID \u8282\u70B9\uFF1A", diagnostics.hidNodes?.join("、") || "无"] }), SP_JSX.jsxs("div", { style: subtle, children: ["\u7CFB\u7EDF event \u8282\u70B9\uFF1A", diagnostics.eventNodes?.join("、") || "无"] }), SP_JSX.jsxs("div", { style: subtle, children: ["evdev \u624B\u67C4\uFF1A", diagnostics.evdev.length ? diagnostics.evdev.join("、") : "未找到"] }), SP_JSX.jsxs("div", { style: subtle, children: ["Root\uFF1A", diagnostics.root ? "是" : "否", "\uFF08UID ", diagnostics.uid, "\uFF09 \u00B7 /dev/uinput\uFF1A", diagnostics.uinput ? "存在" : "不存在"] }), !diagnostics.root && SP_JSX.jsx("div", { style: { color: "#ffd595" }, children: "\u540E\u7AEF\u672A\u83B7\u5F97 root \u6743\u9650\uFF0C\u8BF7\u91CD\u542F Steam Deck \u540E\u91CD\u8BD5\u3002" })] }) }), SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u5F55\u5236\u5012\u8BA1\u65F6", disabled: !idle, selectedOption: recordDelay, rgOptions: [3, 5, 10].map(n => option(n, `${n} 秒`)), onChange: x => setRecordDelay(x.data) }) }), SP_JSX.jsx(Action, { disabled: !idle || busy, onClick: () => void run(() => recordCall(device, recordDelay), true), children: "\u5F00\u59CB\u5F55\u5236\u65B0\u5B8F" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u5EFA\u8BAE\u9009\u62E9 Steam Deck \u539F\u751F HID\u3002\u5012\u8BA1\u65F6\u540E\u8FD4\u56DE\u6E38\u620F\u64CD\u4F5C\uFF0C\u540C\u65F6\u6309 L3 + R3 \u505C\u6B62\u4FDD\u5B58\u3002\u539F\u751F\u6273\u673A\u5F55\u5236\u4E3A\u5168\u6309\u4E0B/\u677E\u5F00\u3002" }) })] }), SP_JSX.jsxs(DFL.PanelSection, { title: "\u666E\u901A\u7EC4\u5408\u952E / \u76F4\u63A5\u56DE\u653E", children: [SP_JSX.jsx(Row, { children: SP_JSX.jsx(DFL.DropdownItem, { label: "\u6E38\u620F\u5185\u89E6\u53D1\u952E", disabled: !idle, selectedOption: trigger, rgOptions: TRIG.map(t => option(t)), onChange: x => setTrigger(x.data) }) }), SP_JSX.jsx(NumberEntry, { label: "\u5FAA\u73AF\u6B21\u6570\uFF080 = \u65E0\u9650\uFF09", value: repeats, set: setRepeats, max: 100, disabled: !idle }), SP_JSX.jsx(NumberEntry, { label: "\u5FAA\u73AF\u95F4\u9694\uFF08\u6BEB\u79D2\uFF09", value: gap, set: setGap, max: 60000, disabled: !idle }), SP_JSX.jsx(Action, { disabled: !idle || !macro?.steps.length || busy, onClick: () => void run(() => armCall(device, selected, trigger, repeats, gap), true), children: "\u542F\u7528\u6E38\u620F\u5185\u5FEB\u6377\u952E" }), SP_JSX.jsx(Action, { disabled: !idle || !macro?.steps.length || busy, onClick: () => void run(() => playCall(device, selected, repeats, gap), true), children: "3 \u79D2\u540E\u76F4\u63A5\u56DE\u653E" }), SP_JSX.jsx(Row, { children: SP_JSX.jsx("div", { style: subtle, children: "\u518D\u6B21\u6309\u89E6\u53D1\u7EC4\u5408\u952E\u53EF\u53D6\u6D88\u672C\u8F6E\u56DE\u653E\u3002L3 + R3 \u7D27\u6025\u505C\u6B62\u5E76\u89E3\u9664\u3002\u5B8F\u901A\u8FC7\u865A\u62DF\u624B\u67C4\u8F93\u51FA\uFF0C\u4E2A\u522B\u6E38\u620F\u53EF\u80FD\u9700\u8C03\u6574\u63A7\u5236\u5668\u987A\u5E8F\u3002\u81EA\u52A8\u9009\u62E9\u6A21\u5F0F\u627E\u4E0D\u5230\u8F93\u5165\u8BBE\u5907\u65F6\uFF0C\u53EA\u5141\u8BB8\u6700\u591A 60 \u79D2\u7684\u6709\u9650\u76F4\u63A5\u56DE\u653E\uFF0C\u9700\u4ECE\u63D2\u4EF6\u505C\u6B62\u3002" }) })] })] });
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
