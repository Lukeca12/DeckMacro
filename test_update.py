import unittest
import ssl
import urllib.error
import json
import tempfile
from pathlib import Path
from unittest.mock import patch, MagicMock
from main import parse_release, VERSION, RELEASE_BASE, update_ssl_context, check_release

def release(tag="v0.3.4", digest="sha256:"+"a"*64):
    return {"tag_name":tag,"draft":False,"prerelease":False,"assets":[
        {"name":"DeckMacro.zip","browser_download_url":RELEASE_BASE+tag+"/DeckMacro.zip","digest":digest}
    ]}

class UpdateTests(unittest.TestCase):
    def test_newer_version(self):
        info=parse_release(release())
        self.assertTrue(info["available"])
        self.assertEqual(info["sha256"],"a"*64)
        self.assertIn("v0.3.4",info["url"])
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
        for tag in ("v0.3.4-beta","v../bad","0.3.1"):
            with self.assertRaises(ValueError):parse_release(release(tag))


    def test_load_system_ca_bundle_without_disabling_verification(self):
        with tempfile.TemporaryDirectory() as tmp:
            ca = Path(tmp)/"system.pem"
            ca.write_text("test CA")
            ctx = MagicMock()
            ctx.verify_mode = ssl.CERT_REQUIRED
            ctx.check_hostname = True
            with patch("main.SYSTEM_CA_BUNDLES", (str(ca), str(ca), str(ca)+"missing")), patch("main.ssl.create_default_context", return_value=ctx):
                self.assertIs(update_ssl_context(),ctx)
            ctx.load_verify_locations.assert_called_once_with(cafile=str(ca.resolve()))
            self.assertEqual(ctx.verify_mode,ssl.CERT_REQUIRED)
            self.assertTrue(ctx.check_hostname)

    def test_real_context_requires_certificates(self):
        ctx = update_ssl_context()
        self.assertEqual(ctx.verify_mode,ssl.CERT_REQUIRED)
        self.assertTrue(ctx.check_hostname)

    def test_request_uses_secure_context(self):
        ctx=update_ssl_context()
        with patch("main.update_ssl_context",return_value=ctx), patch("main.urllib.request.urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value.read.return_value=json.dumps(release()).encode()
            self.assertTrue(check_release()["available"])
            self.assertIs(urlopen.call_args.kwargs["context"],ctx)
            self.assertEqual(urlopen.call_count,1)

    def test_cert_failure_does_not_retry_insecurely(self):
        issue=urllib.error.URLError(ssl.SSLCertVerificationError("unable to get local issuer certificate"))
        with patch("main.urllib.request.urlopen",side_effect=issue) as urlopen:
            with self.assertRaisesRegex(ValueError,"证书验证失败"):
                check_release()
            self.assertEqual(urlopen.call_count,1)
            ctx=urlopen.call_args.kwargs["context"]
            self.assertEqual(ctx.verify_mode,ssl.CERT_REQUIRED)
            self.assertTrue(ctx.check_hostname)
