import json
import struct
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from main import Engine, validate_macro, native_deck_paths, ioctl_code
from test_engine import FakePad
from test_back_buttons import wait_until

class TapRootTests(unittest.TestCase):
    def test_root_manifest(self):
        self.assertIn("root",json.loads(Path("plugin.json").read_text())["flags"])

    def test_hidraw_ioctl_fallback(self):
        def ioctl(fd, cmd, info, mutate):
            self.assertEqual(cmd,ioctl_code(2,"H",3,8))
            info[:]=struct.pack("=IHH",3,0x28de,0x1205 if fd==10 else 0x1200)
        with patch("main.Path.glob",return_value=[]),patch("main.glob.glob",return_value=["/dev/hidraw0","/dev/hidraw1"]),patch("main.os.open",side_effect=[10,11]),patch("main.fcntl.ioctl",side_effect=ioctl),patch("main.os.close") as close:
            self.assertEqual(native_deck_paths(),["/dev/hidraw0"])
            self.assertEqual(close.call_count,2)

    def test_tap_validation(self):
        macro={"name":"tap","steps":[{"button":"A","action":"tap","delay":12}]}
        self.assertEqual(validate_macro(macro)["steps"][0]["hold"],80)
        for bad in (0,-1,True,600001):
            macro["steps"][0]["hold"]=bad
            with self.assertRaises(ValueError):validate_macro(macro)
        macro["steps"][0]["hold"]=30
        macro["steps"].insert(0,{"button":"A","action":"down","delay":0})
        with self.assertRaisesRegex(ValueError,"松开"):validate_macro(macro)

    def test_play_tap_and_cancel(self):
        with tempfile.TemporaryDirectory() as tmp:
            e=Engine(Path(tmp)/"macros.json",FakePad,start_monitor=False)
            try:
                m=e.save({"name":"Tap","steps":[{"button":"A","action":"tap","delay":0,"hold":60},{"button":"B","action":"tap","delay":40,"hold":30}]})
                e._ensure_pad();pad=e.pad;e._start_play(m,1,0)
                e.worker.join(2)
                self.assertEqual([(b,d) for b,d,_ in pad.events],[("A",True),("A",False),("B",True),("B",False)])
                self.assertGreaterEqual(pad.events[1][2]-pad.events[0][2],.058)
                self.assertGreaterEqual(pad.events[2][2]-pad.events[1][2],.035)
                m=e.save({"name":"Long","steps":[{"button":"A","action":"tap","delay":0,"hold":10000}]})
                e._ensure_pad();pad=e.pad;e._start_play(m,1,0)
                wait_until(lambda: "A" in pad.held)
                e.stop();e.worker.join(1)
                self.assertFalse(pad.held)
                self.assertEqual(e.mode,"idle")
            finally:e.close()

    def test_direct_fallback_requires_finite_duration(self):
        with tempfile.TemporaryDirectory() as tmp:
            e=Engine(Path(tmp)/"macros.json",FakePad,start_monitor=False)
            try:
                m=e.save({"name":"Tap","steps":[{"button":"A","action":"tap","delay":0,"hold":80}]})
                with patch.object(e,"_choose_source",side_effect=ValueError("missing")):
                    with self.assertRaises(ValueError):e.play("",m["id"],0,0)
                    with self.assertRaises(ValueError):e.play("",m["id"],100,1000)
                    e.play("",m["id"],1,0)
                self.assertEqual(e.mode,"playing")
                self.assertIn("无实体",e.source_name)
                e.stop();e.worker.join(1)
            finally:e.close()
if __name__=="__main__":unittest.main()
