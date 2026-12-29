"""DeckMacro: local controller macro recorder and editor for Decky.

No network access, no exclusive input grab. Linux x86_64 evdev/uinput.
"""
import asyncio
import copy
import fcntl
import glob
import json
import os
import select
import struct
import threading
import time
import uuid
from pathlib import Path

try:
    import decky
except ImportError:
    decky = None

EV_SYN, EV_KEY, EV_ABS = 0, 1, 3
EVENT = struct.Struct("@llHHi")
KEYS = {"A": 304, "B": 305, "X": 307, "Y": 308, "L1": 310,
        "R1": 311, "View": 314, "Menu": 315, "L3": 317, "R3": 318}
EXTRA = {"L2": 312, "R2": 313, "Up": 544, "Down": 545, "Left": 546, "Right": 547}
BUTTONS = tuple(KEYS) + tuple(EXTRA)
REVERSE = {v: k for k, v in {**KEYS, **EXTRA}.items()}
TRIGGERS = {"L1+R1": {"L1", "R1"}, "View+Menu": {"View", "Menu"},
            "L1+Y": {"L1", "Y"}, "R1+X": {"R1", "X"}, "L3+Y": {"L3", "Y"}}
STOP = {"L3", "R3"}
VIRTUAL_NAME = "DeckMacro Virtual Gamepad"
MAX_STEPS = 6000
MAX_DELAY = 600000
MAX_DURATION = 3600000

def ioctl_code(direction, kind, nr, size=0):
    return (direction << 30) | (size << 16) | (ord(kind) << 8) | nr

def bits(fd, typ, size):
    buf = bytearray(size)
    fcntl.ioctl(fd, ioctl_code(2, "E", 0x20 + typ, size), buf, True)
    return {i for i in range(size * 8) if buf[i//8] & (1 << (i%8))}

def abs_range(fd, code):
    buf = bytearray(24)
    fcntl.ioctl(fd, ioctl_code(2, "E", 0x40 + code, 24), buf, True)
    _, low, high, _, _, _ = struct.unpack("=iiiiii", buf)
    return low, high

def scan_devices():
    result = []
    for path in sorted(glob.glob("/dev/input/event*")):
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
            try:
                namebuf = bytearray(256)
                fcntl.ioctl(fd, ioctl_code(2, "E", 0x06, len(namebuf)), namebuf, True)
                name = bytes(namebuf).split(b"\0", 1)[0].decode("utf-8", "replace")
                if VIRTUAL_NAME.lower() in name.lower():
                    continue
                keyset = bits(fd, EV_KEY, 96)
                # Only gamepads. Never capture keyboards or mice.
                if not {304, 305}.issubset(keyset):
                    continue
                ranges = {}
                for code in (2, 5, 16, 17):
                    try:
                        ranges[code] = abs_range(fd, code)
                    except OSError:
                        pass
                result.append({"id": path, "name": name, "ranges": ranges})
            finally:
                os.close(fd)
        except (OSError, ValueError):
            continue
    def rank(device):
        name = device["name"].lower()
        return (0 if "steam virtual" in name else 1 if "steam deck" in name else
                2 if "x-box" in name or "xbox" in name else 3)
    return sorted(result, key=rank)

class VirtualPad:
    def __init__(self):
        self.fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
        self.held = set()
        try:
            for ev in (EV_KEY, EV_ABS):
                fcntl.ioctl(self.fd, ioctl_code(1, "U", 100, 4), ev)
            for key in KEYS.values():
                fcntl.ioctl(self.fd, ioctl_code(1, "U", 101, 4), key)
            axes = {0: (-32768, 32767), 1: (-32768, 32767), 3: (-32768, 32767),
                    4: (-32768, 32767), 2: (0, 255), 5: (0, 255),
                    16: (-1, 1), 17: (-1, 1)}
            for code, (lo, hi) in axes.items():
                fcntl.ioctl(self.fd, ioctl_code(1, "U", 103, 4), code)
                setup = struct.pack("=H2xiiiiii", code, 0, lo, hi, 0, 0, 0)
                fcntl.ioctl(self.fd, ioctl_code(1, "U", 4, len(setup)), setup)
            setup = struct.pack("=HHHH80sI", 3, 0x045e, 0x028e, 1,
                                VIRTUAL_NAME.encode(), 0)
            fcntl.ioctl(self.fd, ioctl_code(1, "U", 3, len(setup)), setup)
            fcntl.ioctl(self.fd, ioctl_code(0, "U", 1))
            self.ready = time.monotonic() + 1.0
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise

    def emit(self, values):
        if self.fd is None:
            return
        packet = b"".join(EVENT.pack(0, 0, t, code, val) for t, code, val in
                          [*values, (EV_SYN, 0, 0)])
        written = os.write(self.fd, packet)
        if written != len(packet):
            raise OSError("Short uinput write")

    def action(self, button, down):
        if down:
            self.held.add(button)
        else:
            self.held.discard(button)
        if button in KEYS:
            self.emit([(EV_KEY, KEYS[button], int(down))])
        elif button in ("L2", "R2"):
            self.emit([(EV_ABS, 2 if button == "L2" else 5, 255 if down else 0)])
        elif button in ("Left", "Right"):
            self.emit([(EV_ABS, 16, int("Right" in self.held)-int("Left" in self.held))])
        elif button in ("Up", "Down"):
            self.emit([(EV_ABS, 17, int("Down" in self.held)-int("Up" in self.held))])

    def release(self):
        self.held.clear()
        self.emit([(EV_KEY, k, 0) for k in KEYS.values()] +
                  [(EV_ABS, a, 0) for a in (0, 1, 2, 3, 4, 5, 16, 17)])

    def close(self):
        if self.fd is not None:
            try:
                self.release()
            except OSError:
                pass
            try:
                fcntl.ioctl(self.fd, ioctl_code(0, "U", 2))
            finally:
                os.close(self.fd)
                self.fd = None

def validate_macro(obj):
    if not isinstance(obj, dict):
        raise ValueError("宏格式错误")
    name = str(obj.get("name", "")).strip()[:80]
    if not name:
        raise ValueError("请输入宏名称")
    ident = str(obj.get("id") or uuid.uuid4().hex)
    if len(ident) != 32 or any(c not in "0123456789abcdef" for c in ident):
        raise ValueError("宏 ID 无效")
    raw = obj.get("steps", [])
    if not isinstance(raw, list) or len(raw) > MAX_STEPS:
        raise ValueError("步骤数量超过限制")
    steps = []
    total = 0
    for s in raw:
        if not isinstance(s, dict):
            raise ValueError("步骤格式错误")
        action = s.get("action")
        delay = s.get("delay")
        if action not in ("down", "up", "wait") or type(delay) is not int or not 0 <= delay <= MAX_DELAY:
            raise ValueError("动作或延时无效 (0–600000 ms)")
        button = s.get("button", "A")
        if action != "wait" and button not in BUTTONS:
            raise ValueError("不支持的按键")
        total += delay
        steps.append({"action": action, "button": button if action != "wait" else "A", "delay": delay})
    if total > MAX_DURATION:
        raise ValueError("宏时长不能超过一小时")
    return {"id": ident, "name": name, "steps": steps}

class Engine:
    def __init__(self, path, pad_factory=VirtualPad, start_monitor=True):
        self.path = Path(path)
        self.lock = threading.RLock()
        self.shutdown = threading.Event()
        self.cancel = threading.Event()
        self.pad_factory = pad_factory
        self.pad = None
        self.worker = None
        self.monitor = None
        self.macros = []
        self.catalog_revision = uuid.uuid4().hex
        self.error = ""
        self.mode = "idle"
        self.arm_cfg = None
        self.rec = []
        self.rec_begin = 0
        self.rec_last = None
        self.record_id = None
        self.source = None
        self.source_name = ""
        self.held = set()
        self.chord = set()
        self.play_progress = 0
        try:
            if self.path.exists():
                self.macros = [validate_macro(m) for m in json.loads(self.path.read_text())]
        except Exception as e:
            self.error = "读取宏失败，未覆盖原文件：" + str(e)
            self.load_failed = True
        else:
            self.load_failed = False
        if start_monitor:
            self.monitor = threading.Thread(target=self._monitor, daemon=True)
            self.monitor.start()

    def _persist(self, macros):
        if self.load_failed:
            raise ValueError("宏文件损坏；请先备份并修复 macros.json")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(macros, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)
        self.macros = macros
        self.catalog_revision = uuid.uuid4().hex

    def save(self, obj):
        macro = validate_macro(obj)
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止录制或回放")
            updated = [m for m in self.macros if m["id"] != macro["id"]] + [macro]
            if len(updated) > 100:
                raise ValueError("最多保存 100 组宏")
            self._persist(updated)
        return macro

    def delete(self, ident):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止录制或回放")
            self._persist([m for m in self.macros if m["id"] != ident])

    def _get(self, ident):
        m = next((m for m in self.macros if m["id"] == ident), None)
        if not m or not m["steps"]:
            raise ValueError("请先录制或添加宏步骤")
        return copy.deepcopy(m)

    def _device(self, ident):
        devices = scan_devices()
        d = next((d for d in devices if d["id"] == ident), None) if ident else (devices[0] if devices else None)
        if not d:
            raise ValueError("没有找到手柄输入设备。请在游戏模式运行，并在游戏中选择 Steam Virtual Gamepad。")
        return d

    def _choose_source(self, ident):
        d = self._device(ident)
        self.source, self.source_name = d["id"], d["name"]
        self.held.clear()
        self.chord.clear()

    def record(self, ident, delay):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            self._choose_source(ident)
            self.rec = []
            self.rec_last = None
            self.error = ""
            self.rec_begin = time.monotonic() + max(2, min(10, int(delay)))
            self.mode = "countdown"

    def _finish_record(self, trim=False):
        if trim:
            # Remove only the final stop-chord presses, which aren't macro actions.
            while self.rec and self.rec[-1]["action"] == "down" and self.rec[-1]["button"] in STOP:
                self.rec.pop()
        self.mode = "idle"
        self.source = None
        self.held.clear()
        if self.rec:
            try:
                now = time.strftime("%m-%d %H:%M:%S")
                macro = self.save({"name": "录制 " + now, "steps": self.rec})
                self.record_id = macro["id"]
            except Exception as e:
                self.error = str(e)
        else:
            self.error = "未录制到按键。请检查输入设备。"
        self.rec = []
        self.rec_last = None

    def _ensure_pad(self):
        if self.pad is None:
            self.pad = self.pad_factory()

    def arm(self, ident, macro_id, trigger, repeats, gap):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            if trigger not in TRIGGERS:
                raise ValueError("触发键无效")
            macro = self._get(macro_id)
            repeats, gap = self._options(repeats, gap)
            self._choose_source(ident)
            self._ensure_pad()
            self.arm_cfg = (macro, trigger, repeats, gap)
            self.mode = "armed"
            self.error = ""

    @staticmethod
    def _options(repeats, gap):
        if type(repeats) is not int or repeats < 0 or repeats > 100:
            raise ValueError("循环次数应为 0–100，0 表示无限循环")
        if type(gap) is not int or not 0 <= gap <= 60000:
            raise ValueError("循环间隔应为 0–60000 ms")
        return repeats, gap

    def play(self, ident, macro_id, repeats, gap):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            macro = self._get(macro_id)
            repeats, gap = self._options(repeats, gap)
            self._choose_source(ident)
            self._ensure_pad()
            self.error = ""
            self._start_play(macro, repeats, gap, 3.0)

    def _start_play(self, macro, repeats, gap, delay=0):
        if self.worker and self.worker.is_alive():
            return
        self.cancel.clear()
        self.mode = "playing"
        self.play_progress = 0
        pad = self.pad
        self.worker = threading.Thread(target=self._play, args=(pad, macro, repeats, gap, delay), daemon=True)
        self.worker.start()

    def _play(self, pad, macro, repeats, gap, delay):
        try:
            if self.cancel.wait(max(delay, pad.ready-time.monotonic(), 0)):
                return
            count = 0
            while not self.cancel.is_set() and (repeats == 0 or count < repeats):
                deadline = time.monotonic()
                for i, step in enumerate(macro["steps"]):
                    deadline += step["delay"]/1000.0
                    if self.cancel.wait(max(0, deadline-time.monotonic())):
                        return
                    if step["action"] != "wait":
                        pad.action(step["button"], step["action"] == "down")
                    self.play_progress = i + 1
                pad.release()
                count += 1
                # A minimum pause avoids a busy infinite zero-delay macro.
                if (repeats == 0 or count < repeats) and self.cancel.wait(max(0.015, gap/1000.0)):
                    return
        except Exception as e:
            with self.lock:
                self.error = "回放失败：" + str(e)
                self.arm_cfg = None
        finally:
            try:
                pad.release()
            except Exception:
                pass
            with self.lock:
                if self.arm_cfg and not self.shutdown.is_set():
                    self.mode = "armed"
                else:
                    self.mode = "idle"
                    self.source = None
                    self._close_pad()

    def _close_pad(self):
        if self.pad:
            try:
                self.pad.close()
            except OSError:
                pass
            self.pad = None

    def stop(self, save_record=True):
        with self.lock:
            self.arm_cfg = None
            self.cancel.set()
            if self.mode == "recording" and save_record:
                self._finish_record()
            elif self.mode != "playing":
                self.mode = "idle"
                self.source = None
                self.rec = []
                self._close_pad()
            # The playback thread releases keys and closes the pad in its finally.

    def event(self, button, down, stamp):
        with self.lock:
            if self.mode not in ("countdown", "recording", "armed", "playing"):
                return
            if (button in self.held) == down:
                return
            if down:
                self.held.add(button)
            else:
                self.held.discard(button)
            if self.mode == "countdown":
                return
            if down and STOP.issubset(self.held):
                if self.mode == "recording":
                    self._finish_record(trim=True)
                else:
                    self.stop()
                return
            if self.mode == "recording":
                delay = 0 if self.rec_last is None else max(0, min(MAX_DELAY, round((stamp-self.rec_last)*1000)))
                self.rec.append({"button": button, "action": "down" if down else "up", "delay": delay})
                self.rec_last = stamp
                if len(self.rec) >= MAX_STEPS:
                    self._finish_record()
                return
            if self.arm_cfg:
                macro, trigger, repeats, gap = self.arm_cfg
                wanted = TRIGGERS[trigger]
                active = wanted.issubset(self.held)
                if active and not self.chord:
                    self.chord = wanted
                    if self.mode == "playing":
                        self.cancel.set()
                    elif self.mode == "armed":
                        self._start_play(macro, repeats, gap)
                elif not active:
                    self.chord = set()

    def _monitor(self):
        fd, current, ranges = None, None, {}
        axis_buttons = {}
        try:
            while not self.shutdown.is_set():
                with self.lock:
                    if self.mode == "countdown" and time.monotonic() >= self.rec_begin:
                        self.mode = "recording"
                        self.held.clear()
                    path = self.source
                if path != current:
                    if fd is not None:
                        os.close(fd)
                    fd, current, ranges = None, path, {}
                    axis_buttons = {}
                    if path:
                        try:
                            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                            for code in (2, 5, 16, 17):
                                try:
                                    ranges[code] = abs_range(fd, code)
                                except OSError:
                                    pass
                        except OSError as e:
                            self._source_lost(e)
                            continue
                if fd is None:
                    self.shutdown.wait(0.05)
                    continue
                try:
                    if not select.select([fd], [], [], 0.05)[0]:
                        continue
                    data = os.read(fd, EVENT.size * 128)
                    if not data or len(data) % EVENT.size:
                        raise OSError("输入设备已断开")
                    for sec, usec, typ, code, value in EVENT.iter_unpack(data):
                        if self.shutdown.is_set() or self.source != current:
                            break
                        ts = sec + usec/1000000
                        if typ == EV_SYN and code == 3:
                            raise OSError("输入事件缓冲区溢出，请重新录制")
                        if typ == EV_KEY and code in REVERSE and value in (0, 1):
                            self.event(REVERSE[code], value == 1, ts)
                        elif typ == EV_ABS and code in (16, 17):
                            neg, pos = ("Left", "Right") if code == 16 else ("Up", "Down")
                            self.event(neg, value < 0, ts)
                            self.event(pos, value > 0, ts)
                        elif typ == EV_ABS and code in (2, 5) and code in ranges:
                            lo, hi = ranges[code]
                            if hi <= lo or lo < 0:  # avoid misreading centered axes
                                continue
                            button = "L2" if code == 2 else "R2"
                            ratio = (value-lo)/(hi-lo)
                            prev = axis_buttons.get(code, False)
                            pressed = ratio >= (0.35 if prev else 0.55)
                            if pressed != prev:
                                axis_buttons[code] = pressed
                                self.event(button, pressed, ts)
                except BlockingIOError:
                    pass
                except OSError as e:
                    self._source_lost(e)
        finally:
            if fd is not None:
                os.close(fd)

    def _source_lost(self, e):
        with self.lock:
            self.stop(save_record=False)
            self.error = "输入设备错误：" + str(e)

    def status(self, revision=None):
        with self.lock:
            return {"mode": self.mode, "error": self.error, "recordedId": self.record_id,
                    "countdown": max(0, round(self.rec_begin-time.monotonic(), 1)) if self.mode == "countdown" else 0,
                    "recordCount": len(self.rec), "progress": self.play_progress,
                    "source": self.source_name, "armedTrigger": self.arm_cfg[1] if self.arm_cfg else "",
                    "catalogRevision": self.catalog_revision,
                    "macros": None if revision == self.catalog_revision else copy.deepcopy(self.macros)}

    def close(self):
        self.shutdown.set()
        self.stop(save_record=False)
        if self.monitor:
            self.monitor.join(1)
        if self.worker:
            self.worker.join(2)
        with self.lock:
            self._close_pad()

class Plugin:
    async def _main(self):
        folder = getattr(decky, "DECKY_PLUGIN_SETTINGS_DIR", None) or os.environ.get("DECKY_PLUGIN_SETTINGS_DIR") or "/home/deck/homebrew/settings/DeckMacro"
        self.engine = Engine(Path(folder)/"macros.json")

    async def _unload(self):
        if hasattr(self, "engine"):
            await asyncio.to_thread(self.engine.close)

    async def state(self, revision=None):
        return self.engine.status(revision)

    async def devices(self):
        return [{"id": d["id"], "name": d["name"]} for d in scan_devices()]

    async def save_macro(self, macro):
        return self._run(self.engine.save, macro)

    async def delete_macro(self, ident):
        return self._run(self.engine.delete, ident)

    async def start_record(self, device, delay):
        return self._run(self.engine.record, device, delay)

    async def arm_macro(self, device, macro_id, trigger, repeats, gap):
        return self._run(self.engine.arm, device, macro_id, trigger, repeats, gap)

    async def play_macro(self, device, macro_id, repeats, gap):
        return self._run(self.engine.play, device, macro_id, repeats, gap)

    async def stop(self):
        return self._run(self.engine.stop)

    def _run(self, method, *args):
        try:
            result = method(*args)
            return {"ok": True, "data": result}
        except Exception as e:
            return {"ok": False, "error": str(e)}
