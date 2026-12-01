"""Regression checks for offline research utilities."""
import unittest
import tempfile
import subprocess
import sys
from pathlib import Path
import json
ROOT=Path(__file__).resolve().parent
class IntegrityTests(unittest.TestCase):
    def test_retry_success(self):
        p=subprocess.run([sys.executable,str(ROOT/"retry_research.py"),sys.executable,"-c","print('ok')"],capture_output=True,text=True)
        self.assertEqual(p.returncode,0)
    def test_retry_permanent_failure(self):
        p=subprocess.run([sys.executable,str(ROOT/"retry_research.py"),sys.executable,"-c","raise SystemExit(7)"],capture_output=True)
        self.assertEqual(p.returncode,7)
    def test_contract_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp,"kalshi_markets.json").write_text(json.dumps({"markets":[{"ticker":"TEST","open_time":"2025-01-01T00:00:00Z","close_time":"2025-01-01T00:15:00Z","result":"yes"}]}))
            subprocess.run([sys.executable,str(ROOT/"contract_data_validation.py")],cwd=tmp,check=True)
            result=json.loads(Path(tmp,"contract_quality.json").read_text())
            self.assertEqual(result["valid_metadata"],1)
            self.assertFalse(result["profitability_verified"])
if __name__=="__main__":
    unittest.main()
