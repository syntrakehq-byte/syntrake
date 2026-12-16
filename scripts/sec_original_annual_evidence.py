"""Current-only original SEC XBRL instance reader for missing annual facts.
No arbitrary URLs, external XML resolution, issuer-specific fact mappings or writes.
Custom concepts are evidence for review, never automatic standard-fact substitutions.
"""
import argparse
import datetime as dt
import decimal
import hashlib
import json
import re
import time
import urllib.request
import xml.etree.ElementTree as ET

XBRLI = "{http://www.xbrl.org/2003/instance}"
XSI = "{http://www.w3.org/2001/XMLSchema-instance}"
ISO4217 = "http://www.xbrl.org/2003/iso4217"
MAX = 24_000_000
UA = "SYNTRAKE Registry Research security@syntrake.com"
STANDARD = {
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "Revenues", "SalesRevenueNet", "OperatingIncomeLoss",
    "GrossProfit", "NetCashProvidedByUsedInOperatingActivities",
    "PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets",
    "PaymentsToAcquireIntangibleAssets", "DepreciationDepletionAndAmortization",
    "RevenueFromContractWithCustomerIncludingAssessedTax", "PaymentsToAcquireMachineryAndEquipment",
}
RELEVANT = re.compile(r"revenue|netsales|operatingincome|incomefromoperations|capitalexpenditures|paymentstoacquire|depreciation|amortization", re.I)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def fetch(url, accept):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=25) as response:
        if response.status != 200 or response.geturl() != url:
            raise ValueError("SEC_ORIGINAL_HTTP_INVALID")
        data = response.read(MAX + 1)
    if len(data) > MAX:
        raise ValueError("SEC_ORIGINAL_TOO_LARGE")
    return data

def latest_annual(submissions, cik, observed):
    if str(submissions.get("cik", "")).zfill(10) != cik:
        raise ValueError("SEC_CIK_MISMATCH")
    recent = submissions["filings"]["recent"]
    fields = ("form", "accessionNumber", "reportDate", "filingDate", "acceptanceDateTime", "primaryDocument")
    n = len(recent["form"])
    if not 0 < n <= 10000 or any(len(recent[k]) != n for k in fields):
        raise ValueError("SEC_FILING_SCHEMA")
    rows = []
    for form, acc, end, filed, accepted, primary in zip(*(recent[k] for k in fields)):
        if form not in ("10-K", "10-K/A"):
            continue
        a = dt.datetime.fromisoformat(accepted.replace("Z", "+00:00"))
        report, filedate = dt.date.fromisoformat(end), dt.date.fromisoformat(filed)
        if a.tzinfo is None or a > observed or not report <= filedate <= observed.date():
            raise ValueError("SEC_FILING_TIME")
        if not re.fullmatch(r"[0-9]{10}-[0-9]{2}-[0-9]{6}", acc):
            raise ValueError("SEC_ACCESSION_INVALID")
        rows.append((report, a, form, acc, primary))
    rows.sort(reverse=True)
    if not rows or rows[0][2] != "10-K" or len(rows) > 1 and rows[0][:2] == rows[1][:2]:
        raise ValueError("SEC_LATEST_ANNUAL_UNRESOLVED")
    report, accepted, _, acc, primary = rows[0]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.htm", primary) or ".." in primary:
        raise ValueError("SEC_PRIMARY_DOCUMENT_UNSUPPORTED")
    if not 0 <= (observed.date() - report).days <= 450:
        raise ValueError("SEC_ANNUAL_STALE")
    return acc, report.isoformat(), primary, accepted.isoformat()

def parse_instance(raw, cik, end):
    if len(raw) > MAX or re.search(rb"<!\s*(DOCTYPE|ENTITY)\b", raw, re.I) or b"\x00" in raw:
        raise ValueError("SEC_XBRL_XML_INVALID")
    import io
    # Resolve QName currency measures at the element's actual namespace scope,
    # including prefix shadowing. Never infer USD from the suffix alone.
    scopes, usd_units, stack = [], set(), []
    pending = []
    root = None
    for event, elem in ET.iterparse(io.BytesIO(raw), events=("start-ns", "start", "end")):
        if event == "start-ns":
            pending.append(elem)
        elif event == "start":
            scope = dict(scopes[-1]) if scopes else {}
            scope.update(pending); pending.clear()
            scopes.append(scope); stack.append(elem)
            if root is None:
                root = elem
        else:
            if elem.tag == XBRLI + "measure" and len(stack) >= 2 and stack[-2].tag == XBRLI + "unit":
                parts = (elem.text or "").strip().split(":")
                ns = scopes[-1].get(parts[0] if len(parts) == 2 else "", "")
                if len(parts) <= 2 and ns == ISO4217 and parts[-1] == "USD":
                    unit = stack[-2]
                    if len(unit) == 1 and unit.get("id"):
                        usd_units.add(unit.get("id"))
            scopes.pop(); stack.pop()
    if root is None or root.tag != XBRLI + "xbrl":
        raise ValueError("SEC_XBRL_ROOT_INVALID")
    contexts = {}
    seen_contexts = set()
    for ctx in root.findall(XBRLI + "context"):
        cid = ctx.get("id")
        if not cid or cid in seen_contexts:
            raise ValueError("SEC_XBRL_CONTEXT_DUPLICATE")
        seen_contexts.add(cid)
        entity = ctx.find(XBRLI + "entity")
        period = ctx.find(XBRLI + "period")
        if entity is None or period is None:
            continue
        ident = entity.find(XBRLI + "identifier")
        if ident is None or ident.get("scheme") != "http://www.sec.gov/CIK" or (ident.text or "").zfill(10) != cik:
            continue
        if len(entity) != 1 or ctx.find(XBRLI + "scenario") is not None or len(ctx) != 2 or len(period) != 2:
            continue
        start = period.findtext(XBRLI + "startDate")
        stop = period.findtext(XBRLI + "endDate")
        if not start or stop != end:
            continue
        span = (dt.date.fromisoformat(stop)-dt.date.fromisoformat(start)).days + 1
        if 350 <= span <= 380:
            contexts[cid] = start
    if not contexts or len(set(contexts.values())) != 1:
        raise ValueError("SEC_XBRL_ANNUAL_CONTEXT_UNRESOLVED")
    unit_ids = [u.get("id") for u in root.findall(XBRLI + "unit")]
    if len(unit_ids) != len(set(unit_ids)):
        raise ValueError("SEC_XBRL_UNIT_DUPLICATE")
    groups = {}
    for el in root:
        cid, unit = el.get("contextRef"), el.get("unitRef")
        if cid not in contexts or unit not in usd_units or not el.tag.startswith("{"):
            continue
        namespace, tag = el.tag[1:].split("}", 1)
        if not RELEVANT.search(tag) and tag not in STANDARD:
            continue
        standard = bool(re.fullmatch(r"https?://fasb.org/us-gaap/[0-9]{4}(?:-[0-9]{2}-[0-9]{2})?", namespace)) and tag in STANDARD
        bucket = groups.setdefault((namespace, tag, standard), [])
        text = (el.text or "").strip()
        if el.get(XSI + "nil") in ("true", "1") or len(el) or not re.fullmatch(r"-?[0-9]{1,24}(?:\.[0-9]{1,6})?", text):
            bucket.append(None)
        else:
            bucket.append(format(decimal.Decimal(text).normalize(), "f"))
    if len(groups) > 500:
        raise ValueError("SEC_XBRL_CONCEPT_BUDGET")
    rows = []
    for (namespace, tag, standard), values in sorted(groups.items()):
        unique = set(values)
        status = "INVALID" if None in unique else "CONFLICT" if len(unique) != 1 else "REPORTED"
        rows.append(dict(namespace=namespace,tag=tag,scope="STANDARD_FACT" if standard else "CONCEPT_REVIEW_REQUIRED",
                         status=status,value=values[0] if status=="REPORTED" else None))
    return dict(periodStart=next(iter(contexts.values())),periodEnd=end,rows=rows)

def read(cik):
    if not re.fullmatch(r"[0-9]{10}", cik) or cik == "0000000000":
        raise ValueError("SEC_CIK_INVALID")
    source = "https://data.sec.gov/submissions/CIK"+cik+".json"
    submissions = json.loads(fetch(source, "application/json"))
    acc, end, primary, accepted = latest_annual(submissions, cik, dt.datetime.now(dt.timezone.utc))
    # SEC extracted instance convention; missing document is a refusal, no
    # guessing other archive paths. Derived only from validated SEC metadata.
    url = "https://www.sec.gov/Archives/edgar/data/"+str(int(cik))+"/"+acc.replace("-","")+"/"+primary[:-4]+"_htm.xml"
    time.sleep(.2)
    raw = fetch(url, "application/xml,text/xml")
    facts = parse_instance(raw,cik,end)
    return dict(cik=cik,accession=acc,acceptedAt=accepted,sourceUri=url,contentHash=hashlib.sha256(raw).hexdigest(),
                observedAt=dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z"),
                authority="NONE",canonicalPromotion=False,**facts)

if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("cik",nargs="+")
    args=p.parse_args()
    if not 1<=len(args.cik)<=3 or len(set(args.cik))!=len(args.cik):
        p.error("one to three distinct issuers")
    for cik in args.cik:
        result=read(cik)
        print("SEC_ORIGINAL_ANNUAL_EVIDENCE",json.dumps(result,separators=(",",":")))
        time.sleep(.2)
