import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from main import BACK_BITS, BACK_KEYS, Engine, decode_deck_report
from test_engine import FakePad

def report(*keys):
    data = bytearray(64)
    data[:4] = b"\x01\x00\x09\x38"
    for key in keys:
        byte, bit = BACK_BITS[key]
        data[byte] |= 1 << bit
    return bytes(data)

def wait_until(fn, timeout=1.5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if fn():
            return
        time.sleep(.005)
    raise AssertionError("timed out")

class TrackingPad(FakePad):
    def __init__(self):
        super().__init__()
        self.log = []
    def action(self, button, down):
        self.log.append((button, down, frozenset(self.held)))
        super().action(button, down)
    def release(self):
        self.log.append(("release", False, frozenset(self.held)))
        super().release()

class BackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name)/"macros.json"
        self.e = Engine(self.path, TrackingPad, start_monitor=False)
        self.bindings = {}
        self.pipe = None
        for key, button in zip(BACK_KEYS, ("A","B","X","Y")):
            m = self.e.save({"name": key, "steps":[
                {"button":button,"action":"down","delay":0},
                {"button":button,"action":"up","delay":40}]})
            self.bindings[key] = {"macroId":m["id"],"repeats":1,"gap":10}

    def arm(self, initial=None):
        read, self.pipe = os.pipe()
        os.set_blocking(read, False)
        with patch("main.open_native_deck", return_value=(read,"/dev/hidraw-fake",set(initial or []))):
            self.e.arm_back(self.bindings)
        return self.e.pad

    def send(self, *keys):
        os.write(self.pipe, report(*keys))

    def tearDown(self):
        self.e.close()
        if self.pipe is not None:
            os.close(self.pipe)
        self.tmp.cleanup()

    def test_decode_known_report_layout(self):
        # Literal byte positions are checked independently from the report generator.
        for key, i, bit in (("L4",13,1),("L5",9,7),("R4",13,2),("R5",10,0),("L3",10,6),("R3",11,2)):
            d=bytearray(64);d[:3]=b"\x01\x00\x09";d[i]=1<<bit
            self.assertEqual(decode_deck_report(d),{key})
        self.assertIsNone(decode_deck_report(bytes(64)))
        self.assertIsNone(decode_deck_report(report("L4")[:20]))

    def test_four_independent_bindings(self):
        pad=self.arm()
        for i, (key, expected) in enumerate(zip(BACK_KEYS,("A","B","X","Y"))):
            self.send(key)
            wait_until(lambda:len(pad.events)>=2*(i+1))
            wait_until(lambda:self.e.mode=="armed")
            self.send()
            wait_until(lambda:not self.e.back_held)
            self.assertEqual([(b,d) for b,d,_ in pad.events[-2:]],[(expected,True),(expected,False)])
        self.assertEqual(self.e.status()["backBindings"],self.bindings)

    def test_hold_no_retrigger_and_initial_held(self):
        pad=self.arm(["L4"])
        self.send("L4");time.sleep(.05)
        self.assertEqual(pad.events,[])
        self.send();wait_until(lambda:not self.e.back_held)
        self.send("L4")
        wait_until(lambda:len(pad.events)==2)
        self.send("L4");self.send("L4");time.sleep(.06)
        self.assertEqual(len(pad.events),2)

    def test_switch_releases_previous_keys(self):
        m=self.e.save({"name":"Hold","steps":[{"button":"A","action":"down","delay":0},{"button":"A","action":"up","delay":5000}]})
        self.bindings["L4"]["macroId"]=m["id"]
        pad=self.arm()
        self.send("L4");wait_until(lambda:"A" in pad.held)
        self.send("R4");wait_until(lambda:any(b=="X" for b,_,_ in pad.events))
        self.assertTrue(any(b=="X" and down and "A" not in held for b,down,held in pad.log))
        wait_until(lambda:self.e.mode=="armed")
        self.assertFalse(pad.held)

    def test_same_back_toggles_and_emergency_stop(self):
        self.bindings["L4"]["repeats"]=0
        pad=self.arm()
        self.send("L4");wait_until(lambda:self.e.mode=="playing")
        self.send();wait_until(lambda:not self.e.back_held)
        self.send("L4");wait_until(lambda:self.e.mode=="armed")
        self.send();wait_until(lambda:not self.e.back_held)
        self.send("L4");wait_until(lambda:self.e.mode=="playing")
        self.send("L3","R3")
        wait_until(lambda:self.e.mode=="idle")
        self.assertTrue(pad.closed)
        self.assertFalse(pad.held)
        self.assertFalse(self.e.status()["backArmed"])

    def test_single_shot_explicit_mode(self):
        self.bindings["L4"].update(mode="once", repeats=0)
        pad=self.arm()
        self.send("L4")
        wait_until(lambda:"A" in pad.held)
        self.send()
        wait_until(lambda:not self.e.back_held)
        self.send("L4")
        wait_until(lambda:self.e.mode=="armed")
        self.assertEqual([(b,d) for b,d,_ in pad.events],[("A",True),("A",False)])
        self.assertEqual(self.e.status()["backLastKey"],"L4")
        self.assertEqual(self.e.bindings["L4"]["repeats"],1)

    def test_explicit_toggle_runs_until_second_press(self):
        self.bindings["L4"].update(mode="toggle", repeats=1)
        pad=self.arm()
        self.send("L4")
        wait_until(lambda:len(pad.events)>=4)
        self.send()
        wait_until(lambda:not self.e.back_held)
        self.assertEqual(self.e.mode,"playing")
        self.send("L4")
        wait_until(lambda:self.e.mode=="armed")
        self.assertFalse(pad.held)

    def test_hold_repeats_and_releases_on_up(self):
        self.bindings["L4"].update(mode="hold")
        pad=self.arm()
        self.send("L4")
        wait_until(lambda:len(pad.events)>=3)
        self.send()
        wait_until(lambda:self.e.mode=="armed")
        self.assertFalse(pad.held)
        count=len(pad.events)
        time.sleep(.07)
        self.assertEqual(len(pad.events),count)
        self.send("L4")
        wait_until(lambda:len(pad.events)>count)
        self.send()
        wait_until(lambda:self.e.mode=="armed")

    def test_pending_hold_release_does_not_restart(self):
        self.bindings["R4"].update(mode="hold")
        pad=self.arm()
        self.send("L4")
        wait_until(lambda:"A" in pad.held)
        # Lock prevents the playback finalizer from starting the queued key.
        with self.e.lock:
            self.e.back_report({"R4"},self.e.back_session)
            self.e.back_report(set(),self.e.back_session)
        wait_until(lambda:self.e.mode=="armed")
        self.assertFalse(any(b=="X" for b,_,_ in pad.events))
        self.assertFalse(pad.held)

    def test_modes_saved_and_bad_mode_rejected(self):
        self.bindings["L4"].update(mode="hold")
        saved=self.e.save_bindings(self.bindings)
        new=Engine(self.path,TrackingPad,start_monitor=False)
        self.assertEqual(new.bindings,saved)
        self.assertEqual(saved["L4"]["mode"],"hold")
        self.assertEqual(saved["L4"]["repeats"],0)
        new.close()
        self.bindings["L4"]["mode"]="invalid"
        with self.assertRaises(ValueError):
            self.e.save_bindings(self.bindings)

    def test_failed_activation_preserves_binding(self):
        self.bindings["L4"].update(mode="hold")
        with patch("main.open_native_deck",side_effect=ValueError("missing input")):
            with self.assertRaises(ValueError):
                self.e.arm_back(self.bindings)
        self.assertEqual(self.e.mode,"idle")
        self.assertEqual(self.e.bindings["L4"]["mode"],"hold")
        self.assertTrue(self.e.bindings_path.exists())

    def test_configuration_survives_restart(self):
        self.e.save_bindings(self.bindings)
        new=Engine(self.path,TrackingPad,start_monitor=False)
        self.assertEqual(new.bindings,self.bindings)
        self.assertEqual(new.mode,"idle")
        new.close()

    def test_disconnect_stops_and_releases(self):
        self.bindings["L4"]["repeats"]=0
        pad=self.arm()
        self.send("L4");wait_until(lambda:self.e.mode=="playing")
        os.close(self.pipe);self.pipe=None
        wait_until(lambda:self.e.mode=="idle")
        self.assertFalse(pad.held)
        self.assertTrue(pad.closed)
        self.assertIn("断开",self.e.error)

    def test_invalid_binding_rejected(self):
        with self.assertRaises(ValueError):
            self.e.save_bindings({"L3":self.bindings["L4"]})
        with self.assertRaises(ValueError):
            self.e.save_bindings({"L4":{"macroId":"bad","repeats":1,"gap":0}})

if __name__ == "__main__":
    unittest.main()
