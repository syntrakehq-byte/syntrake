import unittest
from sec_original_annual_evidence import parse_instance

def instance(extra="", context_extra="", measure="iso:USD"):
    return f"""<x:xbrl xmlns:x="http://www.xbrl.org/2003/instance" xmlns:iso="http://www.xbrl.org/2003/iso4217" xmlns:g="http://fasb.org/us-gaap/2025" xmlns:c="https://example.com/issuer/2025">
    <x:context id="annual"><x:entity><x:identifier scheme="http://www.sec.gov/CIK">0000824142</x:identifier>{context_extra}</x:entity><x:period><x:startDate>2025-01-01</x:startDate><x:endDate>2025-12-31</x:endDate></x:period></x:context>
    <x:unit id="usd"><x:measure>{measure}</x:measure></x:unit>
    <g:OperatingIncomeLoss contextRef="annual" unitRef="usd">146248000</g:OperatingIncomeLoss>
    <c:NetSales contextRef="annual" unitRef="usd">1442076000</c:NetSales>{extra}</x:xbrl>""".encode()

class OriginalEvidenceTests(unittest.TestCase):
    def test_exact_consolidated_and_custom_never_promoted(self):
        r=parse_instance(instance(),"0000824142","2025-12-31")
        self.assertEqual(len(r["rows"]),2)
        by={x["tag"]:x for x in r["rows"]}
        self.assertEqual(by["OperatingIncomeLoss"]["scope"],"STANDARD_FACT")
        self.assertEqual(by["NetSales"]["scope"],"CONCEPT_REVIEW_REQUIRED")
    def test_conflict_and_currency(self):
        r=parse_instance(instance('<g:OperatingIncomeLoss contextRef="annual" unitRef="usd">1</g:OperatingIncomeLoss>'),"0000824142","2025-12-31")
        v=next(x for x in r["rows"] if x["tag"]=="OperatingIncomeLoss")
        self.assertEqual(v["status"],"CONFLICT");self.assertIsNone(v["value"])
        self.assertEqual(parse_instance(instance(measure="iso:EUR"),"0000824142","2025-12-31")["rows"],[])
    def test_reject_dimension_wrong_issuer_and_doctype(self):
        for raw,cik in [(instance(context_extra="<x:segment/>"),"0000824142"),(instance(),"0000006201"),(b'<!DOCTYPE x [<!ENTITY z "bad">]>'+instance(),"0000824142")]:
            with self.assertRaises(ValueError):parse_instance(raw,cik,"2025-12-31")
if __name__=="__main__":unittest.main()
