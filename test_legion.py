import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from main import Engine, LEGION_SOURCE, UI_SOURCE, LEGION_BITS, decode_legion_buttons
from test_engine import FakePad
from test_back_buttons import wait_until

def report(*keys):
    data=bytearray(32)
    for key in keys:
        pos,bit=LEGION_BITS[key]
        data[pos]|=1<<bit
    return bytes(data)

class LegionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.e=Engine(Path(self.tmp.name)/"macro.json",FakePad,start_monitor=True)
        self.write=None
    def tearDown(self):
        self.e.close()
        if self.write is not None:os.close(self.write)
        self.tmp.cleanup()
    def open_pipe(self):
        fd,self.write=os.pipe()
        os.set_blocking(fd,False)
        return fd,"/dev/hidraw-test",set()
    def test_layout(self):
        self.assertEqual(decode_legion_buttons(bytes([0xf0,0x5b,0xc3])+bytes(29)),{"Right","Left","Down","Up","R1","L1","Y","B","A","View","Menu","Y1","Y2"})
        self.assertIsNone(decode_legion_buttons(bytes(64)))
        virtual=bytearray(64);virtual[:3]=b"\x01\x00\x09";virtual[8]=128;virtual[13]=6
        self.assertEqual(decode_legion_buttons(virtual),{"A","Y1","Y2"})
        for key in LEGION_BITS:self.assertEqual(decode_legion_buttons(report(key)),{key})
    def test_inputplumber_virtual_id(self):
        import struct
        from main import legion_paths
        def ioctl(fd,cmd,buf,mutate):
            buf[:]=struct.pack("=IHH",3,0x28de,0x12ff)
        with patch("main.glob.glob",return_value=["/dev/hidraw2"]),patch("main.os.open",return_value=42),patch("main.fcntl.ioctl",side_effect=ioctl),patch("main.os.close"):
            self.assertEqual(legion_paths(),["/dev/hidraw2"])
    def test_live_snapshot_and_save(self):
        with patch("main.scan_devices",return_value=[]),patch("main.open_legion",return_value=self.open_pipe()):
            self.e.record(LEGION_SOURCE,3)
        self.e.rec_begin=time.monotonic()-1
        wait_until(lambda:self.e.mode=="recording")
        os.write(self.write,report("B"))
        wait_until(lambda:self.e.status()["recordCount"]==1)
        self.assertEqual(self.e.status()["recordHeld"],["B"])
        self.assertEqual(self.e.status()["recordSteps"][0]["action"],"down")
        os.write(self.write,report())
        wait_until(lambda:self.e.status()["recordCount"]==2)
        self.e.stop()
        final=self.e.status()
        self.assertEqual(final["recordCount"],2)
        self.assertEqual(final["recordSteps"][-1]["action"],"up")
        self.assertEqual(len(final["macros"]),1)
    def test_menu_fallback(self):
        self.e.record(UI_SOURCE,2)
        self.e.rec_begin=time.monotonic()-1
        wait_until(lambda:self.e.mode=="recording")
        self.e.ui_event_batch([{"button":"A","down":True,"stamp":1000},{"button":"A","down":False,"stamp":1080}])
        self.assertEqual(self.e.status()["recordSteps"][-1]["delay"],80)
        self.e.stop()
        self.assertEqual(self.e.macros[0]["steps"][1]["action"],"up")
        self.e.ui_event_batch([{"button":"A","down":True,"stamp":1090}])
        self.assertEqual(len(self.e.macros),1)
    def test_back_y1_y2(self):
        m=self.e.save({"name":"test","steps":[{"button":"A","action":"tap","delay":0,"hold":30}]})
        with patch("main.open_legion",return_value=self.open_pipe()):
            self.e.arm_back({"Y1":{"macroId":m["id"],"repeats":1,"gap":0}})
        pad=self.e.pad
        os.write(self.write,report("Y1"))
        wait_until(lambda:len(pad.events)==2)
        self.assertEqual(pad.events[0][:2],("A",True))
        self.e.stop()
    def test_y2_hold_stop(self):
        m=self.e.save({"name":"test","steps":[{"button":"A","action":"tap","delay":0,"hold":100}]})
        with patch("main.open_legion",return_value=self.open_pipe()):
            self.e.arm_back({"Y2":{"macroId":m["id"],"mode":"hold","repeats":0,"gap":0}})
        pad=self.e.pad
        os.write(self.write,report("Y2"))
        wait_until(lambda:"A" in pad.held)
        os.write(self.write,report())
        wait_until(lambda:self.e.mode=="armed")
        self.assertFalse(pad.held)
        self.assertEqual(self.e.status()["backLastKey"],"Y2")

if __name__=="__main__":unittest.main()
