import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from main import Engine, NATIVE_BITS, NATIVE_SOURCE, decode_native_buttons
from test_engine import FakePad
from test_back_buttons import wait_until

def report(*keys):
    data=bytearray(64);data[:4]=b"\x01\x00\x09\x38"
    for key in keys:
        byte,bit=NATIVE_BITS[key];data[byte]|=1<<bit
    return bytes(data)

class NativeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.e=Engine(Path(self.tmp.name)/"macros.json",FakePad,start_monitor=False)
        self.write=None
    def tearDown(self):
        self.e.close()
        if self.write is not None:os.close(self.write)
        self.tmp.cleanup()

    def open_pipe(self,initial=None):
        fd,self.write=os.pipe()
        os.set_blocking(fd,False)
        return fd,"/dev/hidraw-test",set(initial or [])

    def test_every_standard_button_bit(self):
        expected={"R2":(8,0),"L2":(8,1),"R1":(8,2),"L1":(8,3),
                  "Y":(8,4),"B":(8,5),"X":(8,6),"A":(8,7),
                  "Up":(9,0),"Right":(9,1),"Left":(9,2),"Down":(9,3),
                  "View":(9,4),"Menu":(9,6),"L3":(10,6),"R3":(11,2)}
        for key,(byte,bit) in expected.items():
            data=bytearray(64);data[:3]=b"\x01\x00\x09";data[byte]=1<<bit
            self.assertEqual(decode_native_buttons(data),{key})
        self.assertIsNone(decode_native_buttons(bytes(64)))

    def test_auto_native_when_evdev_unavailable(self):
        with patch("main.scan_devices",return_value=[]),patch("main.native_deck_paths",return_value=[]),patch("main.open_native_deck",return_value=self.open_pipe()):
            self.e.record("",3)
        self.assertIn("原生 HID",self.e.source_name)
        self.assertEqual(self.e.mode,"countdown")
        self.assertIsNotNone(self.e.native_session)

    def test_record_native_sequence_and_times(self):
        with patch("main.scan_devices",return_value=[]),patch("main.open_native_deck",return_value=self.open_pipe()):
            self.e.record(NATIVE_SOURCE,3)
        token=self.e.native_session;t=self.e.rec_begin+0.1
        self.e.native_report({"A"},token,t)
        self.e.native_report({"A","X"},token,t+.035)
        self.e.native_report({"X"},token,t+.075)
        self.e.native_report(set(),token,t+.100)
        self.e.native_report({"L3","R3"},token,t+.2)
        self.assertEqual(self.e.mode,"idle")
        self.assertEqual(self.e.macros[0]["steps"],[
            {"button":"A","action":"down","delay":0},
            {"button":"X","action":"down","delay":35},
            {"button":"A","action":"up","delay":40},
            {"button":"X","action":"up","delay":25}])

    def test_real_pipe_record_and_stop(self):
        with patch("main.scan_devices",return_value=[]),patch("main.open_native_deck",return_value=self.open_pipe()):
            self.e.record(NATIVE_SOURCE,3)
        self.e.rec_begin=time.monotonic()-1
        os.write(self.write,report("B","L1"))
        wait_until(lambda: len(self.e.rec)==2)
        os.write(self.write,report())
        wait_until(lambda:len(self.e.rec)==4)
        os.write(self.write,report("L3","R3"))
        wait_until(lambda:self.e.mode=="idle")
        self.assertEqual(len(self.e.macros[0]["steps"]),4)

    def test_auto_evdev_fallback(self):
        with patch("main.scan_devices",return_value=[{"id":"/dev/fake","name":"Steam Gamepad"}]),patch("main.native_deck_paths",return_value=["/dev/hidraw-test"]),patch("main.open_native_deck",side_effect=ValueError("raw denied")):
            self.e.record("",3)
        self.assertEqual(self.e.source,"/dev/fake")
        self.assertIsNone(self.e.native_session)

    def test_native_failure_has_actionable_error(self):
        with patch("main.scan_devices",return_value=[]),patch("main.open_native_deck",side_effect=ValueError("HID report missing")):
            with self.assertRaisesRegex(ValueError,"HID report missing"):
                self.e.record(NATIVE_SOURCE,3)
        self.assertEqual(self.e.mode,"idle")

    def test_countdown_ignores_prior_held(self):
        with patch("main.scan_devices",return_value=[]),patch("main.open_native_deck",return_value=self.open_pipe({"A"})):
            self.e.record(NATIVE_SOURCE,3)
        token=self.e.native_session;t=self.e.rec_begin
        self.e.native_report({"A","X"},token,t-.1)
        self.e.native_report(set(),token,t+.01)
        self.assertEqual(self.e.rec,[])
        self.e.native_report({"B"},token,t+.05)
        self.e.native_report(set(),token,t+.08)
        self.e.native_report({"L3","R3"},token,t+.1)
        self.assertEqual([s["button"] for s in self.e.macros[0]["steps"]],["B","B"])

    def test_native_combo_playback(self):
        m=self.e.save({"name":"Macro","steps":[{"button":"A","action":"down","delay":0},{"button":"A","action":"up","delay":20}]})
        with patch("main.scan_devices",return_value=[]),patch("main.open_native_deck",return_value=self.open_pipe()):
            self.e.arm(NATIVE_SOURCE,m["id"],"L1+R1",1,20)
        pad=self.e.pad
        os.write(self.write,report("L1","R1"))
        wait_until(lambda:len(pad.events)==2)
        wait_until(lambda:self.e.mode=="armed")
        os.write(self.write,report("L3","R3"))
        wait_until(lambda:self.e.mode=="idle")
        self.assertTrue(pad.closed)

if __name__=="__main__":
    unittest.main()
