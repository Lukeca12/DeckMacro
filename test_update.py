import unittest
from main import parse_release, VERSION, RELEASE_BASE

def release(tag="v0.3.2", digest="sha256:"+"a"*64):
    return {"tag_name":tag,"draft":False,"prerelease":False,"assets":[
        {"name":"DeckMacro.zip","browser_download_url":RELEASE_BASE+tag+"/DeckMacro.zip","digest":digest}
    ]}

class UpdateTests(unittest.TestCase):
    def test_newer_version(self):
        info=parse_release(release())
        self.assertTrue(info["available"])
        self.assertEqual(info["sha256"],"a"*64)
        self.assertIn("v0.3.2",info["url"])
    def test_no_downgrade(self):
        for tag in ("v"+VERSION,"v0.2.9"):
            self.assertFalse(parse_release(release(tag))["available"])
    def test_numerical_comparison(self):
        self.assertTrue(parse_release(release("v0.10.0"))["available"])
    def test_reject_wrong_asset(self):
        data=release()
        data["assets"][0]["browser_download_url"]="https://example.com/DeckMacro.zip"
        with self.assertRaises(ValueError):parse_release(data)
    def test_reject_unverified_release(self):
        for bad in ("","sha256:bad",None):
            with self.assertRaises(ValueError):parse_release(release(digest=bad))
        d=release();d["prerelease"]=True
        with self.assertRaises(ValueError):parse_release(d)
    def test_reject_bad_tags(self):
        for tag in ("v0.3.2-beta","v../bad","0.3.1"):
            with self.assertRaises(ValueError):parse_release(release(tag))
