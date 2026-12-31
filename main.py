"""DeckMacro: local controller macro recorder and editor for Decky.

No exclusive input grab. Linux x86_64 evdev/uinput.
Network is used only for an explicit GitHub update check.
"""
import asyncio
import copy
import fcntl
import glob
import json
import os
import re
import urllib.request
import urllib.error
import ssl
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

RELEASE_API = "https://api.github.com/repos/Lukeca12/DeckMacro/releases/latest"
RELEASE_BASE = "https://github.com/Lukeca12/DeckMacro/releases/download/"
VERSION = "0.4.0"

def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}", value):
        raise ValueError("无效的发布版本")
    return tuple(int(part) for part in value.split("."))

def parse_release(data, current=VERSION):
    if not isinstance(data, dict) or data.get("draft") or data.get("prerelease"):
        raise ValueError("没有找到正式发布版本")
    tag = data.get("tag_name", "")
    if not isinstance(tag, str) or not tag.startswith("v"):
        raise ValueError("GitHub 发布标签无效")
    latest = tag[1:]
    available = version_tuple(latest) > version_tuple(current)
    result = {"current": current, "latest": latest, "available": available}
    if available:
        url = RELEASE_BASE + tag + "/DeckMacro.zip"
        assets = data.get("assets", [])
        if not isinstance(assets, list):
            raise ValueError("发布附件格式无效")
        asset = next((x for x in assets if isinstance(x, dict) and x.get("name") == "DeckMacro.zip"
                      and x.get("browser_download_url") == url), None)
        digest = asset.get("digest", "") if asset else ""
        if not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-fA-F]{64}", digest):
            raise ValueError("新版尚未提供有效的 ZIP 校验值；请稍后重试")
        result.update(url=url, sha256=digest[7:].lower())
    return result

# SteamOS is Arch-based, and Decky's bundled Python may look in a different
# OpenSSL installation for the trust store. Load the OS bundle explicitly,
# in addition to the normal OpenSSL defaults. Never turn off verification.
SYSTEM_CA_BUNDLES = (
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/ca-certificates/extracted/tls-ca-bundle.pem",
    "/etc/ssl/cert.pem",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem",
)

def update_ssl_context():
    context = ssl.create_default_context()
    loaded = set()
    for candidate in SYSTEM_CA_BUNDLES:
        try:
            path = Path(candidate).resolve(strict=True)
            if path in loaded or not path.is_file():
                continue
            context.load_verify_locations(cafile=str(path))
            loaded.add(path)
        except (OSError, ssl.SSLError):
            continue
    # Both hostname and chain verification remain mandatory.
    return context

def check_release():
    req = urllib.request.Request(RELEASE_API, headers={"User-Agent": "DeckMacro/" + VERSION,
                                 "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=12, context=update_ssl_context()) as response:
            raw = response.read(512*1024+1)
    except urllib.error.HTTPError as e:
        if e.code in (403, 429):
            raise ValueError("GitHub API 请求受限（HTTP " + str(e.code) + "），请稍后重试") from e
        raise ValueError("GitHub API 请求失败（HTTP " + str(e.code) + "）") from e
    except urllib.error.URLError as e:
        if isinstance(e.reason, ssl.SSLCertVerificationError):
            raise ValueError("GitHub HTTPS 证书验证失败：系统信任链不完整。请检查系统日期、网络或代理；未关闭证书验证。") from e
        raise ValueError("无法连接 GitHub：" + str(e.reason)) from e
    if len(raw) > 512*1024:
        raise ValueError("GitHub 发布信息过大")
    return parse_release(json.loads(raw))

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
BACK_KEYS = ("L4", "L5", "R4", "R5", "Y1", "Y2")
# Valve Deck controller state report (type 0x09), documented by hid-steam.
# Read only button bits; no keyboard, mouse, gyro, or touchpad capture.
BACK_BITS = {"L4": (13, 1), "L5": (9, 7), "R4": (13, 2),
             "R5": (10, 0), "L3": (10, 6), "R3": (11, 2)}

def decode_deck_report(data):
    if len(data) != 64 or data[:3] != b"\x01\x00\x09":
        return None
    return {key for key, (offset, bit) in BACK_BITS.items()
            if data[offset] & (1 << bit)}

NATIVE_SOURCE = "native-deck"
NATIVE_BITS = {**BACK_BITS, "R2": (8, 0), "L2": (8, 1), "R1": (8, 2),
               "L1": (8, 3), "Y": (8, 4), "B": (8, 5), "X": (8, 6),
               "A": (8, 7), "Up": (9, 0), "Right": (9, 1), "Left": (9, 2),
               "Down": (9, 3), "View": (9, 4), "Menu": (9, 6)}

def decode_native_buttons(data):
    if len(data) != 64 or data[:3] != b"\x01\x00\x09":
        return None
    return {key for key, (offset, bit) in NATIVE_BITS.items()
            if data[offset] & (1 << bit)}

def native_deck_paths():
    """Only Valve's built-in Deck controller VID/PID, not unrelated HID devices."""
    paths = []
    for item in sorted(Path("/sys/class/hidraw").glob("hidraw*")):
        try:
            dev = (item / "device").resolve()
            matched = False
            # Standard HID uevent plus USB parent fallback for different kernels.
            for parent in (dev, *list(dev.parents)[:6]):
                try:
                    ident = next((line[7:] for line in (parent / "uevent").read_text().splitlines()
                                  if line.startswith("HID_ID=")), "")
                    parts = ident.split(":")
                    if len(parts) == 3 and int(parts[1], 16) == 0x28DE and int(parts[2], 16) == 0x1205:
                        matched = True
                        break
                except (OSError, ValueError):
                    pass
                try:
                    if (parent / "idVendor").read_text().strip().lower() == "28de" and (parent / "idProduct").read_text().strip().lower() == "1205":
                        matched = True
                        break
                except OSError:
                    pass
            if matched:
                node = "/dev/" + item.name
                if os.path.exists(node):
                    paths.append(node)
        except OSError:
            continue
    # Some systems expose /dev/hidraw but not the matching sysfs class.
    # Ask the kernel for the raw device identity instead of guessing by name.
    for node in sorted(glob.glob("/dev/hidraw*")):
        if node in paths:
            continue
        try:
            fd = os.open(node, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            try:
                info = bytearray(8)
                fcntl.ioctl(fd, ioctl_code(2, "H", 0x03, len(info)), info, True)
                _, vendor, product = struct.unpack("=IHH", info)
                if (vendor, product) == (0x28DE, 0x1205):
                    paths.append(node)
            finally:
                os.close(fd)
        except OSError:
            continue
    return paths

# Legion Go S hardware protocol (InputPlumber legion_go_s driver):
# VID 1a86, PID e310/e311, USB gamepad interface 06, 32-byte state.
LEGION_SOURCE = "native-legion"
UI_SOURCE = "steam-menu"
LEGION_BITS = {
    "Right": (0, 7), "Left": (0, 6), "Down": (0, 5), "Up": (0, 4),
    "R3": (0, 3), "L3": (0, 2), "R2": (1, 7), "R1": (1, 6),
    "L2": (1, 5), "L1": (1, 4), "Y": (1, 3), "X": (1, 2),
    "B": (1, 1), "A": (1, 0), "Menu": (2, 7), "View": (2, 6),
    "Y2": (2, 1), "Y1": (2, 0),
}

def decode_legion_buttons(data):
    if len(data) == 64:
        # InputPlumber Deck-UHID target presents Legion Go S as 28de:12ff.
        keys = decode_native_buttons(data)
        if keys is None:
            return None
        return (keys - {"L4", "L5", "R4", "R5"}) | ({"Y1"} if "L4" in keys else set()) | ({"Y2"} if "R4" in keys else set())
    if len(data) != 32:
        return None
    return {key for key, (offset, bit) in LEGION_BITS.items()
            if data[offset] & (1 << bit)}

def legion_paths():
    paths = []
    for node in sorted(glob.glob("/dev/hidraw*")):
        try:
            fd = os.open(node, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            try:
                info = bytearray(8)
                fcntl.ioctl(fd, ioctl_code(2, "H", 3, 8), info, True)
                _, vid, pid = struct.unpack("=IHH", info)
            finally:
                os.close(fd)
        except OSError:
            continue
        # InputPlumber's virtual target has no physical USB interface.
        if (vid, pid) == (0x28de, 0x12ff):
            paths.append(node)
            continue
        if vid != 0x1a86 or pid not in (0xe310, 0xe311):
            continue
        # Physical interfaces share VID/PID; only interface 06 is the gamepad.
        dev = (Path("/sys/class/hidraw") / Path(node).name / "device").resolve()
        for parent in (dev, *dev.parents):
            try:
                interface = int((parent / "bInterfaceNumber").read_text().strip(), 16)
            except (OSError, ValueError):
                continue
            if interface == 6:
                paths.append(node)
            break
    return paths

def open_legion(timeout=1.5):
    return probe_native(legion_paths(), decode_legion_buttons, "Legion Go S", timeout)

def root_hint():
    return "" if os.geteuid() == 0 else "（Decky 后端未以 root 运行，请重启 Steam Deck 后重试）"

def open_native_deck(timeout=1.5):
    """Probe read-only; never write HID reports or grab an input device.
    Keep only the interface that actually sends Deck controller state packets.
    """
    return probe_native(native_deck_paths(), decode_native_buttons, "Steam Deck", timeout)

def probe_native(candidates, decoder, label, timeout):
    fds = {}
    selected = None
    denied = []
    try:
        for path in candidates:
            try:
                fds[os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)] = path
            except OSError as e:
                denied.append(f"{path}: {e.strerror}")
                continue
        end = time.monotonic() + timeout
        while fds and time.monotonic() < end:
            ready, _, _ = select.select(list(fds), [], [], max(0, end-time.monotonic()))
            for fd in ready:
                try:
                    data = os.read(fd, 64)
                    if not data:
                        raise OSError("device disconnected")
                except BlockingIOError:
                    continue
                except OSError:
                    os.close(fd)
                    del fds[fd]
                    continue
                state = decoder(data)
                if state is not None:
                    selected = fd
                    return fd, fds[fd], state
        reason = ("没有找到 " + label + " 原生 HID 节点" if not candidates else
                  "; ".join(denied) if denied and not fds else
                  "发现 " + ", ".join(candidates) + "，但未收到有效的手柄状态报告")
        raise ValueError(reason + root_hint() + "。请在游戏模式中重试，或运行输入诊断。")
    finally:
        for fd in fds:
            if fd != selected:
                os.close(fd)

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

# Existing Steam Input output is already the game-facing controller. Writing
# input_event to its evdev handle injects into the same Linux input device
# without creating a new controller, changing slots or grabbing hardware.
def steam_output_name(name):
    return isinstance(name, str) and (name == "Steam Virtual Gamepad" or
        re.fullmatch(r"Microsoft X-Box 360 pad [0-9]+", name) is not None)

def evdev_name(fd):
    buf = bytearray(256)
    fcntl.ioctl(fd, ioctl_code(2, "E", 0x06, len(buf)), buf, True)
    return bytes(buf).split(b"\0", 1)[0].decode("utf-8", "replace")

def is_virtual_event(path):
    if not re.fullmatch(r"/dev/input/event[0-9]+", path):
        return False
    try:
        actual = (Path("/sys/class/input") / Path(path).name / "device").resolve(strict=True)
        return str(actual).startswith("/sys/devices/virtual/input/")
    except OSError:
        return False

def scan_merge_outputs():
    result = []
    for path in sorted(glob.glob("/dev/input/event*")):
        if not is_virtual_event(path):
            continue
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
            try:
                name = evdev_name(fd)
                if steam_output_name(name) and set(KEYS.values()).issubset(bits(fd, EV_KEY, 96)):
                    result.append({"id": path, "name": name})
            finally:
                os.close(fd)
        except OSError:
            continue
    return result

def select_merge_output(target, outputs):
    candidates = [d for d in outputs if not target or d["name"] == target]
    if len(candidates) != 1:
        if not candidates:
            raise ValueError("未找到游戏的 Steam Input 虚拟手柄。先启动游戏并启用 Steam Input，再刷新输出设备。")
        raise ValueError("检测到多个游戏输出手柄，请在设置 → 宏输出方式中选择一个。")
    return candidates[0]

class MergedPad:
    """Experimental direct output to an existing, validated Steam virtual pad.

    No EVIOCGRAB, no uinput creation, no writes to physical hardware. Only
    release buttons/axes injected by this instance, never reset unrelated axes.
    """
    def __init__(self, device, physical=lambda: set()):
        path = device["id"]
        if not is_virtual_event(path) or not steam_output_name(device["name"]):
            raise ValueError("拒绝写入非 Steam 虚拟手柄")
        self.fd = os.open(path, os.O_RDWR | os.O_NONBLOCK | os.O_CLOEXEC | os.O_NOFOLLOW)
        self.name = device["name"]
        self.path = path
        self.physical = physical
        self.ready = time.monotonic()
        self.held = set()
        self.owned_keys = set()
        self.owned_axes = {}
        self.axes = {}
        try:
            if not is_virtual_event(path) or evdev_name(self.fd) != self.name or not set(KEYS.values()).issubset(bits(self.fd, EV_KEY, 96)):
                raise ValueError("输出节点已改变或不是支持的手柄")
            caps = bits(self.fd, EV_ABS, 16)
            for code in (2, 5, 16, 17):
                if code in caps:
                    lo, hi = abs_range(self.fd, code)
                    if (code in (2,5) and 0 <= lo < hi) or (code in (16,17) and lo < 0 < hi):
                        self.axes[code] = (lo, hi)
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise

    def key_state(self, code):
        buf = bytearray(96)
        fcntl.ioctl(self.fd, ioctl_code(2, "E", 0x18, len(buf)), buf, True)
        return bool(buf[code//8] & (1 << (code%8)))

    def axis_state(self, code):
        buf = bytearray(24)
        fcntl.ioctl(self.fd, ioctl_code(2, "E", 0x40 + code, len(buf)), buf, True)
        return struct.unpack("=iiiiii", buf)[0]

    def emit(self, typ, code, value):
        if self.fd is None:
            raise OSError("合并输出已关闭")
        data = EVENT.pack(0,0,typ,code,value) + EVENT.pack(0,0,EV_SYN,0,0)
        if os.write(self.fd,data) != len(data):
            raise OSError("合并输出写入不完整")
        # Some drivers ignore injection. Check actual state instead of silently
        # reporting success. Overlapping live input can also change the state.
        observed = int(self.key_state(code)) if typ == EV_KEY else self.axis_state(code)
        if observed != value:
            raise OSError("游戏手柄未接受合并指令或实体输入同时改变，请尝试兼容模式")

    def action(self, button, down):
        if down:
            self.held.add(button)
        else:
            self.held.discard(button)
        physical = self.physical()
        if button in KEYS:
            code = KEYS[button]
            if down:
                if code not in self.owned_keys and not self.key_state(code) and button not in physical:
                    self.owned_keys.add(code)
                    self.emit(EV_KEY,code,1)
            elif code in self.owned_keys:
                if button not in physical and self.key_state(code):
                    self.emit(EV_KEY,code,0)
                self.owned_keys.discard(code)
            return
        axis, involved = ((2,{"L2"}) if button=="L2" else (5,{"R2"}) if button=="R2" else
                          (16,{"Left","Right"}) if button in ("Left","Right") else (17,{"Up","Down"}))
        if axis not in self.axes:
            raise ValueError("当前游戏手柄不支持 " + button + " 合并输出")
        lo, hi = self.axes[axis]
        neutral = lo if axis in (2,5) else 0
        if axis in (2,5):
            desired = hi if self.held & involved else neutral
        else:
            neg,pos = ("Left","Right") if axis==16 else ("Up","Down")
            desired = lo if neg in self.held and pos not in self.held else hi if pos in self.held and neg not in self.held else 0
        current = self.axis_state(axis)
        if physical & involved or (axis in self.owned_axes and current != self.owned_axes[axis]):
            self.owned_axes.pop(axis, None)
            return
        if axis not in self.owned_axes and current != neutral:
            return
        if current != desired:
            self.owned_axes[axis] = desired
            self.emit(EV_ABS,axis,desired)
        if desired == neutral:
            self.owned_axes.pop(axis,None)

    def release(self):
        if self.fd is None:
            return
        physical = self.physical()
        # Try all owned controls even if one release fails.
        error = None
        for code in list(self.owned_keys):
            try:
                if REVERSE.get(code) not in physical and self.key_state(code):
                    self.emit(EV_KEY,code,0)
            except OSError as e:
                error=e
            else:
                self.owned_keys.discard(code)
        for axis,value in list(self.owned_axes.items()):
            try:
                involved = {2:{"L2"},5:{"R2"},16:{"Left","Right"},17:{"Up","Down"}}[axis]
                neutral = self.axes[axis][0] if axis in (2,5) else 0
                if not physical & involved and self.axis_state(axis)==value:
                    self.emit(EV_ABS,axis,neutral)
            except OSError as e:
                error=e
            else:
                self.owned_axes.pop(axis,None)
        self.held.clear()
        if error:
            raise error

    def close(self):
        if self.fd is not None:
            try:
                self.release()
            finally:
                os.close(self.fd)
                self.fd=None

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
    held = set()
    for s in raw:
        if not isinstance(s, dict):
            raise ValueError("步骤格式错误")
        action = s.get("action")
        delay = s.get("delay")
        if action not in ("down", "up", "wait", "tap") or type(delay) is not int or not 0 <= delay <= MAX_DELAY:
            raise ValueError("动作或延时无效 (0–600000 ms)")
        button = s.get("button", "A")
        if action != "wait" and button not in BUTTONS:
            raise ValueError("不支持的按键")
        total += delay
        step = {"action": action, "button": button if action != "wait" else "A", "delay": delay}
        if action == "tap":
            hold = s.get("hold", 80)
            if type(hold) is not int or not 1 <= hold <= MAX_DELAY:
                raise ValueError("触发按住时间应为 1–600000 ms")
            if button in held:
                raise ValueError("触发前请先松开已按住的 " + button)
            step["hold"] = hold
            total += hold
        elif action == "down":
            held.add(button)
        elif action == "up":
            held.discard(button)
        steps.append(step)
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
        self.output_mode = "merged" if pad_factory is VirtualPad else "virtual"
        self.output_target = ""
        self.output_label = ""
        self.physical_snapshot = set()
        self.output_path = self.path.with_name("output_settings.json")
        if self.output_path.is_file():
            try:
                cfg = json.loads(self.output_path.read_text())
                if cfg.get("mode") in ("merged","virtual") and (not cfg.get("target") or steam_output_name(cfg["target"])):
                    self.output_mode=cfg["mode"]
                    self.output_target=cfg.get("target","")
            except (OSError, ValueError, AttributeError):
                pass
        self.pad = None
        self.worker = None
        self.monitor = None
        self.macros = []
        self.catalog_revision = uuid.uuid4().hex
        self.error = ""
        self.mode = "idle"
        self.arm_cfg = None
        self.back_cfg = {}
        self.back_session = None
        self.back_thread = None
        self.native_session = None
        self.native_thread = None
        self.native_held = set()
        self.native_decoder = decode_native_buttons
        self.rec_recent = []
        self.ui_record = False
        self.rec_started = 0
        self.rec_final_count = 0
        self.back_held = set()
        self.back_playing = ""
        self.back_last_key = ""
        self.pending_back = None
        self.bindings_path = self.path.with_name("back_bindings.json")
        self.bindings = {}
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
        self.bindings_load_failed = False
        try:
            if self.bindings_path.exists():
                self.bindings = self._validate_bindings(json.loads(self.bindings_path.read_text()), allow_missing=True)
        except Exception as e:
            self.bindings_load_failed = True
            self.error = "背键绑定文件无法读取，已保留原文件：" + str(e)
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
            self.bindings = {k: v for k, v in self.bindings.items() if v["macroId"] != ident}

    def _validate_bindings(self, bindings, allow_missing=False):
        if not isinstance(bindings, dict) or set(bindings) - set(BACK_KEYS):
            raise ValueError("背键绑定格式无效")
        output = {}
        for key, item in bindings.items():
            if not isinstance(item, dict):
                raise ValueError("背键绑定格式无效")
            macro_id = item.get("macroId")
            if not macro_id:
                continue
            if not isinstance(macro_id, str):
                raise ValueError("宏 ID 无效")
            exists = any(m["id"] == macro_id for m in self.macros)
            if not exists:
                if allow_missing:
                    continue
                raise ValueError(key + " 绑定的宏不存在")
            repeats, gap = self._options(item.get("repeats", 1), item.get("gap", 250))
            mode = item.get("mode")
            if mode is not None:
                if mode not in ("once", "toggle", "hold"):
                    raise ValueError("背键触发方式无效")
                repeats = 1 if mode == "once" else 0
            output[key] = {"macroId": macro_id, "repeats": repeats, "gap": gap}
            if mode is not None:
                output[key]["mode"] = mode
        return output

    def save_bindings(self, bindings):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先解除快捷键")
            if self.bindings_load_failed:
                raise ValueError("背键绑定文件损坏；请先备份并修复 back_bindings.json")
            result = self._validate_bindings(bindings)
            self.bindings_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.bindings_path.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(result, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.bindings_path)
            self.bindings = result
            self.error = ""
            return copy.deepcopy(result)

    def arm_back(self, bindings=None):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            if self.back_thread and self.back_thread.is_alive():
                raise ValueError("上一轮背键监听正在退出，请稍后再试")
            if bindings is not None:
                self.save_bindings(bindings)
            config = {}
            is_legion = bool(legion_paths()) or any(k in self.bindings for k in ("Y1", "Y2"))
            active_keys = ("Y1", "Y2") if is_legion else ("L4", "L5", "R4", "R5")
            for key, binding in self.bindings.items():
                if key not in active_keys:
                    continue
                config[key] = (self._get(binding["macroId"]), binding["repeats"], binding["gap"],
                               binding.get("mode", "toggle" if binding["repeats"] == 0 else "once"))
            if not config:
                raise ValueError("请至少绑定一个非空宏")
            if is_legion:
                config = {k:v for k,v in config.items() if k in ("Y1", "Y2")}
                if not config:
                    raise ValueError("Legion Go S 请绑定 Y1/Y2")
                fd, path, initial = open_legion()
                decoder = decode_legion_buttons
                label = "Legion Go S"
            else:
                config = {k:v for k,v in config.items() if k in BACK_BITS}
                if not config:
                    raise ValueError("Steam Deck 请绑定 L4/L5/R4/R5")
                fd, path, initial = open_native_deck()
                decoder = decode_native_buttons
                label = "Steam Deck"
            try:
                self._ensure_pad()
            except Exception:
                os.close(fd)
                raise
            session = object()
            self.back_session = session
            self.back_cfg = config
            self.back_last_key = ""
            self.back_held = set(initial)
            self.physical_snapshot = set(initial) & set(BUTTONS)
            self.source = None
            self.source_name = label + " 原生背键 (" + path.rsplit("/", 1)[-1] + ")"
            self.mode = "armed"
            self.error = ""
            self.back_thread = threading.Thread(target=self._back_monitor, args=(fd, session, decoder), daemon=True)
            try:
                self.back_thread.start()
            except Exception:
                os.close(fd)
                self.stop()
                raise

    def _back_monitor(self, fd, session, decoder):
        try:
            last_report = time.monotonic()
            while not self.shutdown.is_set() and self.back_session is session:
                if time.monotonic() - last_report > 3:
                    raise OSError("原生手柄报告中断，请重新启用背键")
                if not select.select([fd], [], [], 0.1)[0]:
                    continue
                try:
                    data = os.read(fd, 64)
                except BlockingIOError:
                    continue
                if not data:
                    raise OSError("原生手柄已断开")
                held = decoder(data)
                if held is not None:
                    last_report = time.monotonic()
                    self.back_report(held, session)
        except Exception as e:
            with self.lock:
                if self.back_session is session:
                    self.physical_snapshot = set()
                    self.stop()
                    self.error = "背键监听停止：" + str(e)
        finally:
            os.close(fd)

    def back_report(self, held, session):
        with self.lock:
            if self.back_session is not session or self.mode not in ("armed", "playing"):
                return
            pressed = held - self.back_held
            self.back_held = set(held)
            self.physical_snapshot = set(held) & set(BUTTONS)
            seen = next((k for k in BACK_KEYS if k in pressed), None)
            if seen:
                self.back_last_key = seen
            if pressed and STOP.issubset(held):
                self.stop()
                return
            # A hold trigger must stop even if a release and another press arrive together.
            if self.pending_back and self.pending_back[4] == "hold" and self.pending_back[3] not in held:
                self.pending_back = None
            if self.back_playing and self.back_cfg[self.back_playing][3] == "hold" and self.back_playing not in held:
                self.cancel.set()
            # Deterministic priority for keys pressed in a single report.
            key = next((k for k in BACK_KEYS if k in pressed and k in self.back_cfg), None)
            if not key:
                return
            macro, repeats, gap, trigger_mode = self.back_cfg[key]
            if self.mode == "armed":
                self._start_play(macro, repeats, gap, back_key=key)
            elif self.pending_back and key == self.pending_back[3] and trigger_mode == "toggle":
                self.pending_back = None
            elif key == self.back_playing and not self.cancel.is_set():
                # Single-shot ignores extra presses; toggle stops on the next edge.
                if trigger_mode == "toggle":
                    self.pending_back = None
                    self.cancel.set()
            else:
                # Switch only after the old macro has released its virtual buttons.
                self.pending_back = (macro, repeats, gap, key, trigger_mode)
                self.cancel.set()

    def _get(self, ident):
        m = next((m for m in self.macros if m["id"] == ident), None)
        if not m or not m["steps"]:
            raise ValueError("请先录制或添加宏步骤")
        return copy.deepcopy(m)

    def _choose_source(self, ident):
        """Prefer a working native Deck source in Auto mode; retain evdev fallback."""
        self.held.clear()
        self.physical_snapshot = set()
        self.chord.clear()
        self.source = None
        self.native_session = None
        if self.native_thread and self.native_thread.is_alive():
            raise ValueError("上一轮输入监听正在退出，请稍候重试")
        devices = scan_devices()
        self.native_decoder = decode_native_buttons
        if ident == LEGION_SOURCE or (not ident and legion_paths()):
            try:
                fd, path, initial = open_legion()
                self.native_decoder = decode_legion_buttons
                self.source_name = "Legion Go S 原生 HID (" + path.rsplit("/", 1)[-1] + ")"
                return fd, initial
            except (ValueError, OSError):
                if ident == LEGION_SOURCE:
                    raise
        if ident == NATIVE_SOURCE or (not ident and (native_deck_paths() or not devices)):
            try:
                fd, path, initial = open_native_deck()
                self.source_name = "Steam Deck 原生 HID (" + path.rsplit("/", 1)[-1] + ")"
                return fd, initial
            except (ValueError, OSError) as e:
                if ident == NATIVE_SOURCE or not devices:
                    raise ValueError(str(e)) from e
        d = next((d for d in devices if d["id"] == ident), None) if ident else (devices[0] if devices else None)
        if not d:
            raise ValueError("没有找到所选输入手柄。" + root_hint() + "请选择 Steam Deck 原生 HID，或运行输入诊断。")
        self.source, self.source_name = d["id"], d["name"]
        return None

    def _activate_native(self, opened):
        if opened is None:
            return
        fd, initial = opened
        if self.mode == "idle":
            os.close(fd)
            return
        session = object()
        self.native_session = session
        self.native_held = set(initial) & set(BUTTONS)
        self.physical_snapshot = set(self.native_held)
        self.native_thread = threading.Thread(target=self._native_monitor, args=(fd, session, self.native_decoder), daemon=True)
        try:
            self.native_thread.start()
        except BaseException:
            os.close(fd)
            self.stop(save_record=False)
            raise

    def _native_monitor(self, fd, session, decoder):
        try:
            last = time.monotonic()
            while not self.shutdown.is_set() and self.native_session is session:
                if time.monotonic() - last > 3 and self.mode in ("armed", "playing"):
                    raise OSError("原生 HID 报告中断")
                if not select.select([fd], [], [], 0.05)[0]:
                    continue
                try:
                    data = os.read(fd, 64)
                except BlockingIOError:
                    continue
                if not data:
                    raise OSError("原生手柄已断开")
                held = decoder(data)
                if held is None:
                    continue
                stamp = time.monotonic()
                last = stamp
                self.native_report(held, session, stamp)
        except Exception as e:
            with self.lock:
                if self.native_session is session:
                    self.physical_snapshot = set()
                    self.stop(save_record=True)
                    self.error = "原生输入已停止：" + str(e)
        finally:
            os.close(fd)

    def native_report(self, held, session, stamp):
        """Convert state-report edges to the same step recorder used by evdev."""
        with self.lock:
            if self.native_session is not session:
                return
            current = set(held) & set(BUTTONS)
            previous = self.native_held
            self.native_held = current
            self.physical_snapshot = set(current)
            if self.mode == "countdown":
                if stamp < self.rec_begin:
                    return
                self.mode = "recording"
                self.held.clear()
            # Release edges before press edges; all changes of one frame share a timestamp.
            for button in BUTTONS:
                if button in previous and button not in current:
                    self.event(button, False, stamp)
            for button in BUTTONS:
                if button in current and button not in previous:
                    self.event(button, True, stamp)
            # A chord held across the countdown can still be used to stop.
            if STOP.issubset(current) and not STOP.issubset(previous):
                if self.mode == "recording":
                    self._finish_record(trim=True)
                elif self.mode in ("armed", "playing"):
                    self.stop()

    def record(self, ident, delay):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            # Validate before opening a device.
            countdown = max(2, min(10, int(delay)))
            self.ui_record = ident == UI_SOURCE
            if self.ui_record:
                self.source = None
                self.source_name = "Steam 菜单按键（备用录制）"
                self.held.clear()
                opened = None
            else:
                opened = self._choose_source(ident)
            self.rec = []
            self.rec_recent = []
            self.rec_final_count = 0
            self.record_id = None
            self.rec_last = None
            self.error = ""
            self.rec_begin = time.monotonic() + countdown
            self.rec_started = self.rec_begin
            self.mode = "countdown"
            self._activate_native(opened)

    def ui_event_batch(self, events):
        with self.lock:
            if not self.ui_record or self.mode not in ("countdown", "recording"):
                return
            if not isinstance(events, list) or len(events) > 128:
                raise ValueError("输入事件批次无效")
            for e in events:
                if (not isinstance(e, dict) or e.get("button") not in BUTTONS
                    or type(e.get("down")) is not bool or type(e.get("stamp")) not in (int, float)
                    or not 0 <= e["stamp"] <= 1e12):
                    raise ValueError("输入事件格式无效")
                if self.mode == "recording":
                    self.event(e["button"], e["down"], e["stamp"]/1000.0)

    def _finish_record(self, trim=False):
        if trim:
            # Remove only the final stop-chord presses, which aren't macro actions.
            while self.rec and self.rec[-1]["action"] == "down" and self.rec[-1]["button"] in STOP:
                self.rec.pop()
        self.rec_recent = copy.deepcopy(self.rec[-40:])
        self.rec_final_count = len(self.rec)
        self.ui_record = False
        self.mode = "idle"
        self.source = None
        self.native_session = None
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

    def set_output(self, mode, target=""):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止录制或回放")
            if mode not in ("merged","virtual") or not isinstance(target,str) or (target and not steam_output_name(target)):
                raise ValueError("输出方式无效")
            self.output_path.parent.mkdir(parents=True,exist_ok=True)
            tmp=self.output_path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"mode":mode,"target":target}))
            os.replace(tmp,self.output_path)
            self.output_mode,self.output_target=mode,target
            self.output_label=""
            self.error=""

    def _ensure_pad(self):
        if self.pad is not None:
            return
        if self.output_mode == "merged":
            device=select_merge_output(self.output_target,scan_merge_outputs())
            if self.source == device["id"]:
                raise ValueError("录制/触发输入和游戏输出不能是同一节点，请在设置中选择原生 HID")
            self.pad = MergedPad(device,lambda: self.physical_snapshot)
            self.output_label="合并 · "+device["name"]
        else:
            self.pad = self.pad_factory()
            self.output_label="独立虚拟手柄"

    def arm(self, ident, macro_id, trigger, repeats, gap):
        with self.lock:
            if self.mode != "idle":
                raise ValueError("请先停止当前操作")
            if trigger not in TRIGGERS:
                raise ValueError("触发键无效")
            macro = self._get(macro_id)
            repeats, gap = self._options(repeats, gap)
            opened = self._choose_source(ident)
            try:
                self._ensure_pad()
            except Exception:
                if opened:
                    os.close(opened[0])
                self.source = None
                raise
            self.arm_cfg = (macro, trigger, repeats, gap)
            self.mode = "armed"
            self.error = ""
            self._activate_native(opened)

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
            try:
                opened = self._choose_source(ident)
            except ValueError as e:
                if ident or repeats == 0:
                    raise
                runtime = sum(s["delay"] + s.get("hold", 0) for s in macro["steps"]) * repeats + max(0, repeats-1)*gap
                if runtime > 60000:
                    raise ValueError("未找到急停手柄；仅允许自动模式下不超过 60 秒的有限直接回放") from e
                self.source = None
                self.source_name = "无实体输入监听（请用插件停止按钮）"
                opened = None
            try:
                self._ensure_pad()
            except Exception:
                if opened:
                    os.close(opened[0])
                self.source = None
                raise
            self.error = ""
            self._start_play(macro, repeats, gap, 3.0)
            self._activate_native(opened)

    def _start_play(self, macro, repeats, gap, delay=0, back_key=""):
        # State transitions and the engine lock serialize all starts.
        self.cancel.clear()
        self.mode = "playing"
        self.play_progress = 0
        self.back_playing = back_key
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
                    if step["action"] == "tap":
                        pad.action(step["button"], True)
                        # Preserve the requested hold even if an earlier action ran late.
                        deadline = max(deadline, time.monotonic()) + step["hold"]/1000.0
                        if self.cancel.wait(max(0, deadline-time.monotonic())):
                            return
                        pad.action(step["button"], False)
                    elif step["action"] != "wait":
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
                self.back_session = None
                self.back_cfg = {}
                self.pending_back = None
        finally:
            try:
                pad.release()
            except Exception:
                pass
            with self.lock:
                self.back_playing = ""
                if (self.arm_cfg or self.back_session is not None) and not self.shutdown.is_set():
                    self.mode = "armed"
                    pending, self.pending_back = self.pending_back, None
                    if pending and self.back_session is not None:
                        macro, repeats, gap, key, trigger_mode = pending
                        self.worker = None
                        if trigger_mode != "hold" or key in self.back_held:
                            self._start_play(macro, repeats, gap, back_key=key)
                else:
                    self.mode = "idle"
                    self.source = None
                    self.native_session = None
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
            self.back_session = None
            self.native_session = None
            self.back_cfg = {}
            self.pending_back = None
            self.cancel.set()
            self.ui_record = False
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
            if self.native_session is None and self.back_session is None:
                self.physical_snapshot = set(self.held)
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
                            self._source_lost(e, path)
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
                    self._source_lost(e, current)
        finally:
            if fd is not None:
                os.close(fd)

    def _source_lost(self, e, expected=None):
        with self.lock:
            if expected is not None and self.source != expected:
                return
            self.physical_snapshot = set()
            self.stop(save_record=True)
            self.error = "输入设备错误：" + str(e)

    def status(self, revision=None):
        with self.lock:
            return {"mode": self.mode, "error": self.error, "recordedId": self.record_id,
                    "countdown": max(0, round(self.rec_begin-time.monotonic(), 1)) if self.mode == "countdown" else 0,
                    "recordCount": len(self.rec) if self.mode in ("countdown", "recording") else self.rec_final_count,
                    "recordSteps": copy.deepcopy(self.rec[-40:] if self.mode in ("countdown", "recording") else self.rec_recent),
                    "recordHeld": sorted(self.held) if self.mode == "recording" else [],
                    "recordElapsed": max(0, round((time.monotonic()-self.rec_started)*1000)) if self.mode == "recording" else 0,
                    "progress": self.play_progress,
                    "source": self.source_name,
                    "armedTrigger": self.arm_cfg[1] if self.arm_cfg else "",
                    "backArmed": self.back_session is not None,
                    "backPlaying": self.back_playing,
                    "backLastKey": self.back_last_key,
                    "outputMode": self.output_mode, "outputTarget": self.output_target, "outputLabel": self.output_label,
                    "backBindings": copy.deepcopy(self.bindings),
                    "catalogRevision": self.catalog_revision,
                    "macros": None if revision == self.catalog_revision else copy.deepcopy(self.macros)}

    def close(self):
        self.shutdown.set()
        self.stop(save_record=False)
        if self.monitor:
            self.monitor.join(1)
        if self.back_thread:
            self.back_thread.join(1)
        if self.native_thread:
            self.native_thread.join(1)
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

    async def check_update(self):
        return await asyncio.to_thread(self._run, check_release)

    async def state(self, revision=None):
        return self.engine.status(revision)

    async def devices(self):
        return [{"id": LEGION_SOURCE, "name": "Legion Go S 原生 HID", "available": bool(legion_paths())}, {"id": NATIVE_SOURCE, "name": "Steam Deck 原生 HID"}] + [
            {"id": d["id"], "name": d["name"]} for d in scan_devices()]

    async def output_devices(self):
        return await asyncio.to_thread(scan_merge_outputs)

    async def set_output(self, mode, target=""):
        return self._run(self.engine.set_output, mode, target)

    async def input_diagnostics(self):
        def inspect():
            paths = native_deck_paths()
            legion = legion_paths()
            devices = scan_devices()
            fd = None
            try:
                fd, path, _ = open_legion() if legion else open_native_deck()
                raw = ("Legion Go S" if legion else "Steam Deck") + " 原生 HID 已收到有效报告：" + path
            except (OSError, ValueError) as e:
                raw = str(e)
            finally:
                if fd is not None:
                    os.close(fd)
            return {"native": raw, "paths": paths + legion, "legionPaths": legion, "evdev": [d["name"] for d in devices],
                    "root": os.geteuid() == 0, "uid": os.geteuid(),
                    "hidNodes": sorted(glob.glob("/dev/hidraw*")),
                    "eventNodes": sorted(glob.glob("/dev/input/event*")),
                    "uinput": os.path.exists("/dev/uinput")}
        if self.engine.mode != "idle":
            return {"ok": False, "error": "请停止录制或回放后检查设备"}
        return await asyncio.to_thread(self._run, inspect)

    async def save_macro(self, macro):
        return self._run(self.engine.save, macro)

    async def delete_macro(self, ident):
        return self._run(self.engine.delete, ident)

    async def ui_record_events(self, events):
        return self._run(self.engine.ui_event_batch, events)

    async def start_record(self, device, delay):
        return await asyncio.to_thread(self._run, self.engine.record, device, delay)

    async def arm_macro(self, device, macro_id, trigger, repeats, gap):
        return await asyncio.to_thread(self._run, self.engine.arm, device, macro_id, trigger, repeats, gap)

    async def save_back_bindings(self, bindings):
        return self._run(self.engine.save_bindings, bindings)

    async def arm_back(self, bindings):
        return await asyncio.to_thread(self._run, self.engine.arm_back, bindings)

    async def play_macro(self, device, macro_id, repeats, gap):
        return await asyncio.to_thread(self._run, self.engine.play, device, macro_id, repeats, gap)

    async def cancel_record(self):
        if self.engine.mode not in ("countdown", "recording"):
            return {"ok": False, "error": "没有进行中的录制"}
        return self._run(self.engine.stop, False)

    async def stop(self):
        return self._run(self.engine.stop)

    def _run(self, method, *args):
        try:
            result = method(*args)
            return {"ok": True, "data": result}
        except Exception as e:
            return {"ok": False, "error": str(e)}
