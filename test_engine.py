import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from main import Engine, validate_macro, ioctl_code, EVENT, VirtualPad

class FakePad:
    def __init__(self):
        self.ready = 0
        self.events = []
        self.held = set()
        self.closed = False
    def action(self,b,down):
        self.events.append((b,down,time.monotonic()))
        if down: self.held.add(b)
        else: self.held.discard(b)
    def release(self):
        self.held.clear()
    def close(self):
        self.release()
        self.closed = True

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.file=Path(self.tmp.name)/"macros.json"
        self.engine=Engine(self.file,FakePad,start_monitor=False)
        self.device=patch("main.scan_devices",return_value=[{"id":"/dev/fake","name":"Steam Virtual Gamepad"}])
        self.device.start()
    def tearDown(self):
        self.engine.close()
        self.device.stop()
        self.tmp.cleanup()
    def macro(self,steps=None):
        return self.engine.save({"name":"Combo","steps":steps or [
            {"button":"A","action":"down","delay":0},
            {"button":"X","action":"down","delay":31},
            {"button":"A","action":"up","delay":25},
            {"button":"X","action":"up","delay":10}]})
    def test_record_timing_chord_and_persistence(self):
        e=self.engine
        e.record("",3)
        e.mode="recording"
        e.event("A",True,10.0)
        e.event("X",True,10.025)
        e.event("A",False,10.040)
        e.event("X",False,10.100)
        e.event("L3",True,10.400)
        e.event("R3",True,10.420)
        self.assertEqual(e.mode,"idle")
        self.assertEqual([s["delay"] for s in e.macros[0]["steps"]],[0,25,15,60])
        self.assertEqual([s["button"] for s in e.macros[0]["steps"]],["A","X","A","X"])
        loaded=Engine(self.file,FakePad,start_monitor=False)
        self.assertEqual(loaded.macros,e.macros)
        loaded.close()
    def test_edit_reorder_delete(self):
        macro=self.macro()
        macro["steps"].reverse()
        macro["steps"][0]["delay"]=77
        macro["steps"].insert(1,{"button":"A","action":"wait","delay":99})
        saved=self.engine.save(macro)
        self.assertEqual(saved["steps"][0]["delay"],77)
        self.assertEqual(saved["steps"][1]["action"],"wait")
        self.assertEqual(len(self.engine.macros),1)
        self.engine.delete(macro["id"])
        self.assertEqual(self.engine.macros,[])
    def test_arm_and_replay_exact_order(self):
        e=self.engine;m=self.macro()
        e.arm("",m["id"],"L1+R1",2,20)
        pad=e.pad
        e.event("L1",True,1)
        e.event("R1",True,1.01)
        e.worker.join(2)
        self.assertEqual(e.mode,"armed")
        self.assertEqual([(b,d) for b,d,_ in pad.events],
                         [("A",True),("X",True),("A",False),("X",False)]*2)
        self.assertGreaterEqual(pad.events[1][2]-pad.events[0][2],.025)
        self.assertLess(pad.events[1][2]-pad.events[0][2],.12)
        self.assertEqual(pad.held,set())
        e.stop()
        self.assertTrue(pad.closed)
    def test_emergency_stop_releases(self):
        e=self.engine;m=self.macro([{"button":"A","action":"down","delay":0},
                                     {"button":"A","action":"up","delay":10000}])
        e.arm("",m["id"],"L1+R1",0,250)
        pad=e.pad
        e.event("L1",True,1);e.event("R1",True,1)
        for _ in range(100):
            if pad.held:break
            time.sleep(.005)
        self.assertIn("A",pad.held)
        e.event("L3",True,2);e.event("R3",True,2)
        e.worker.join(1)
        self.assertEqual(e.mode,"idle")
        self.assertTrue(pad.closed)
        self.assertFalse(pad.held)
    def test_trigger_toggle(self):
        e=self.engine;m=self.macro([{"button":"A","action":"down","delay":5000}])
        e.arm("",m["id"],"L1+R1",0,10)
        e.event("L1",True,1); e.event("R1",True,1)
        e.event("L1",False,2); e.event("L1",True,3)
        e.worker.join(1)
        self.assertEqual(e.mode,"armed")
    def test_invalid_steps_and_corrupt_file(self):
        with self.assertRaises(ValueError):
            validate_macro({"name":"bad","steps":[{"action":"down","button":"A","delay":-5}]})
        self.file.write_text("{corrupt")
        e=Engine(self.file,FakePad,start_monitor=False)
        with self.assertRaises(ValueError):
            e.save({"name":"test","steps":[]})
        self.assertEqual(self.file.read_text(),"{corrupt")
        e.close()
    def test_linux_abi(self):
        self.assertEqual(EVENT.size,24)
        self.assertEqual(ioctl_code(1,"U",3,92),0x405c5503)
        self.assertEqual(ioctl_code(1,"U",4,28),0x401c5504)
        self.assertEqual(ioctl_code(1,"U",100,4),0x40045564)
    def test_virtual_button_translation(self):
        p=VirtualPad.__new__(VirtualPad)
        p.held=set()
        result=[]
        p.emit=lambda values: result.append(values)
        p.action("Left",True)
        p.action("Right",True)
        p.action("Left",False)
        p.action("R2",True)
        p.action("R2",False)
        self.assertEqual(result,[[(3,16,-1)],[(3,16,0)],[(3,16,1)],[(3,5,255)],[(3,5,0)]])
if __name__=="__main__":
    unittest.main()
