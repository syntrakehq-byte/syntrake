import datetime as dt
import runpy
import unittest
from pathlib import Path

reader = runpy.run_path(str(Path(__file__).with_name("sec-nport-identity-evidence.py")))
now = dt.datetime(2026, 12, 16, tzinfo=dt.timezone.utc)

def holding(symbol, code, name="Test Corp", extra=""):
    return f"""<invstOrSec><identifiers><ticker value="{symbol}"/><isin value="{code}"/></identifiers>
    <name>{name}</name><title>Common Stock</title><units>NS</units><curCd>USD</curCd>
    <assetCat>EC</assetCat><issuerCat>CORP</issuerCat><isRestrictedSec>N</isRestrictedSec>
    {extra}</invstOrSec>"""

def extract(rows, observed=now):
    xml = f"""<edgarSubmission xmlns="http://www.sec.gov/edgar/nport">
      <genInfo><repPdDate>2026-10-31</repPdDate></genInfo>{rows}</edgarSubmission>"""
    return reader["parse"](xml.encode(), observed)["rows"]

class IdentityTests(unittest.TestCase):
    def test_generic_and_conflicts(self):
        first = holding("FIRST", "US0378331005")
        second = holding("SECOND", "US5949181045")
        self.assertEqual(len(extract(first+second+first)), 2)
        for bad in (holding("FIRST","US0378331005","Other"),
                    holding("THIRD","US0378331005")):
            self.assertEqual([x["ticker"] for x in extract(first+bad+second)], ["SECOND"])
    def test_invalid_isin_derivative_and_stale(self):
        for row in (holding("BAD","US0378331006"), holding("D","US0378331005",extra="<derivativeInfo/>")):
            with self.assertRaises(ValueError):
                extract(row)
        with self.assertRaises(ValueError):
            extract(holding("FIRST","US0378331005"), now+dt.timedelta(days=121))

if __name__ == "__main__":
    unittest.main()
