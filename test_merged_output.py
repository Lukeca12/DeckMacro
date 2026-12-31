import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from main import (Engine, MergedPad, KEYS, EVENT, EV_KEY, EV_ABS, select_merge_output,
                  steam_output_name, is_virtual_event)
from test_engine import FakePad

class SimulatedMerged(MergedPad):
    def __init__(self):
        self.fd=1
        self.held=set()
        self.owned_keys=set()
        self.owned_axes={}
        self.axes={2:(0,255),5:(0,255),16:(-1,1),17:(-1,1)}
        self.keys=set()
        self.values={a:0 for a in self.axes}
        self.physical_held=set()
        self.physical=lambda: self.physical_held
        self.writes=[]
    def key_state(self,k):return k in self.keys
    def axis_state(self,a):return self.values[a]
    def emit(self,typ,code,val):
        self.writes.append((typ,code,val))
        if typ==EV_KEY:
            if val:self.keys.add(code)
            else:self.keys.discard(code)
        else:self.values[code]=val

class MergeTests(unittest.TestCase):
    def test_merge_same_node_and_no_new_virtual_device(self):
        with tempfile.TemporaryDirectory() as tmp:
            e=Engine(Path(tmp)/"macros.json",FakePad,start_monitor=False)
            e.set_output("merged")
            d={"id":"/dev/input/event9","name":"Microsoft X-Box 360 pad 0"}
            fake=FakePad()
            with patch("main.scan_merge_outputs",return_value=[d]),patch("main.MergedPad",return_value=fake) as m:
                e._ensure_pad()
                m.assert_called_once()
                self.assertIs(e.pad,fake)
                self.assertIn(d["name"],e.status()["outputLabel"])
            e.stop()
            self.assertTrue(fake.closed)
            e.close()
    def test_block_feedback_into_trigger_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            e=Engine(Path(tmp)/"macros.json",FakePad,start_monitor=False)
            e.set_output("merged")
            d={"id":"/dev/input/event9","name":"Steam Virtual Gamepad"}
            e.source=d["id"]
            with patch("main.scan_merge_outputs",return_value=[d]),patch("main.MergedPad") as m:
                with self.assertRaisesRegex(ValueError,"同一节点"):e._ensure_pad()
                m.assert_not_called()
            e.close()
    def test_selection_fails_closed(self):
        a={"id":"/dev/input/event8","name":"Microsoft X-Box 360 pad 0"}
        b={"id":"/dev/input/event9","name":"Microsoft X-Box 360 pad 1"}
        self.assertEqual(select_merge_output("",[a]),a)
        self.assertEqual(select_merge_output(b["name"],[a,b]),b)
        for target,items in [("",[]),("",[a,b]),(a["name"],[b]),(a["name"],[a,a])]:
            with self.assertRaises(ValueError):select_merge_output(target,items)
        self.assertFalse(steam_output_name("DeckMacro Virtual Gamepad"))
        self.assertFalse(steam_output_name("Keyboard"))
        self.assertFalse(is_virtual_event("/dev/uinput"))
        self.assertFalse(is_virtual_event("/tmp/event1"))
    def test_releases_only_macro_owned_keys(self):
        p=SimulatedMerged()
        p.keys.add(KEYS["B"])
        p.action("A",True)
        p.action("B",True)
        p.release()
        self.assertEqual(p.keys,{KEYS["B"]})
        self.assertEqual(p.writes,[(EV_KEY,KEYS["A"],1),(EV_KEY,KEYS["A"],0)])
    def test_physical_overlap_is_not_released(self):
        p=SimulatedMerged()
        p.action("A",True)
        p.physical_held.add("A")
        p.action("A",False)
        self.assertIn(KEYS["A"],p.keys)
        self.assertEqual(p.writes,[(EV_KEY,KEYS["A"],1)])
        p.release()
        self.assertIn(KEYS["A"],p.keys)
    def test_dpad_trigger_and_no_unrelated_axis_reset(self):
        p=SimulatedMerged()
        p.values[0]=1234
        p.values[5]=200
        p.action("Left",True)
        p.action("Right",True)
        p.action("Right",False)
        p.action("L2",True)
        p.action("R2",True)
        p.release()
        self.assertEqual(p.values[0],1234)
        self.assertEqual(p.values[5],200)
        self.assertEqual(p.values[2],0)
        self.assertEqual(p.values[16],0)
    def test_physical_axis_change_is_preserved(self):
        p=SimulatedMerged()
        p.action("Left",True)
        p.values[16]=1
        p.release()
        self.assertEqual(p.values[16],1)
    def test_write_verification_rejects_ignored_injection(self):
        p=SimulatedMerged()
        with patch("main.os.write",return_value=2*EVENT.size) as write:
            with self.assertRaisesRegex(OSError,"未接受"):
                MergedPad.emit(p,EV_KEY,KEYS["A"],1)
            payload=write.call_args.args[1]
            self.assertEqual(list(EVENT.iter_unpack(payload)),[(0,0,EV_KEY,KEYS["A"],1),(0,0,0,0,0)])
    def test_reject_nonvirtual_node_before_open(self):
        with patch("main.is_virtual_event",return_value=False),patch("main.os.open") as op:
            with self.assertRaises(ValueError):MergedPad({"id":"/dev/input/event7","name":"Steam Virtual Gamepad"})
            op.assert_not_called()
    def test_config_persistence(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Path(tmp)/"macros.json"
            e=Engine(f,FakePad,start_monitor=False)
            e.set_output("merged","Microsoft X-Box 360 pad 0")
            other=Engine(f,FakePad,start_monitor=False)
            self.assertEqual(other.output_mode,"merged")
            self.assertEqual(other.output_target,"Microsoft X-Box 360 pad 0")
            with self.assertRaises(ValueError):other.set_output("merged","keyboard")
            e.close();other.close()

if __name__=="__main__":unittest.main()
