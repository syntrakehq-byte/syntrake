"""Bounded current observation of a specific public SEC N-PORT filing.
Extract only identity metadata for eligible common shares; no holdings values.
No dynamic URLs, redirects, credential use, historical backdating or writes to DB.
"""
import datetime as dt
import hashlib
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET

URL = "https://www.sec.gov/Archives/edgar/data/919160/000139834426020820/primary_doc.xml"
NS = {"n": "http://www.sec.gov/edgar/nport"}
MAX_BYTES = 16_000_000

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def valid_isin(value):
    if not re.fullmatch(r"[A-Z]{2}[A-Z0-9]{9}[0-9]", value):
        return False
    digits = "".join(str(int(c, 36)) for c in value)
    terms = [int(c) * (1 + i % 2) for i, c in enumerate(reversed(digits))]
    return sum(t // 10 + t % 10 for t in terms) % 10 == 0

def parse(raw, observed):
    if len(raw) > MAX_BYTES or re.search(rb"<!\s*(DOCTYPE|ENTITY)\b", raw, re.I):
        raise ValueError("NPORT_INVALID_XML")
    root = ET.fromstring(raw)
    if root.tag != "{http://www.sec.gov/edgar/nport}edgarSubmission":
        raise ValueError("NPORT_SCHEMA_INVALID")
    report = root.findtext(".//n:genInfo/n:repPdDate", namespaces=NS)
    day = dt.date.fromisoformat(report or "")
    age = (observed.date() - day).days
    if not 0 <= age <= 120:
        raise ValueError("NPORT_STALE")
    out, conflicts, owners = {}, set(), {}
    for item in root.findall(".//n:invstOrSec", NS):
        ids = item.find("n:identifiers", NS)
        if ids is None:
            continue
        tick = ids.find("n:ticker", NS)
        isin = ids.find("n:isin", NS)
        if tick is None:
            continue
        ticker = tick.get("value", "")
        if not re.fullmatch(r"[A-Z0-9][A-Z0-9.-]{0,19}", ticker):
            continue
        # Derivative holdings do not establish direct security ownership.
        if item.find("n:derivativeInfo", NS) is not None:
            continue
        text = lambda tag: (item.findtext("n:" + tag, default="", namespaces=NS) or "").strip()
        name = " ".join(re.sub(r"[^A-Z0-9 ]", " ", text("name").upper()).split())
        if (text("title").upper() != "COMMON STOCK" or text("units") != "NS"
            or text("curCd") != "USD" or text("assetCat") != "EC"
            or text("issuerCat") != "CORP" or text("isRestrictedSec") != "N"):
            continue
        code = isin.get("value", "") if isin is not None else ""
        if (not valid_isin(code) or not 1 <= len(name) <= 256
            or len(ids.findall("n:ticker", NS)) != 1 or len(ids.findall("n:isin", NS)) != 1):
            conflicts.add(ticker)
            continue
        row = dict(ticker=ticker, isin=code, name=name, currency="USD")
        if ticker in out and out[ticker] != row:
            conflicts.add(ticker)
        if code in owners and owners[code] != ticker:
            conflicts.update([ticker, owners[code]])
        owners[code] = ticker
        out[ticker] = row
    out = {k:v for k,v in out.items() if k not in conflicts}
    if not out or len(out) > 10000:
        raise ValueError("NPORT_INVALID_UNIVERSE")
    return dict(sourceUri=URL, hash=hashlib.sha256(raw).hexdigest(),
                observedAt=observed.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                reportDate=day.isoformat(), rows=[out[t] for t in sorted(out)])

if __name__ == "__main__":
    req = urllib.request.Request(URL, headers={"User-Agent": "SYNTRAKE Registry Research security@syntrake.com", "Accept": "application/xml,text/xml"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as res:
        if res.status != 200 or res.geturl() != URL:
            raise ValueError("NPORT_HTTP_INVALID")
        data = res.read(MAX_BYTES + 1)
    result = parse(data, dt.datetime.now(dt.timezone.utc))
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump(result, f, separators=(",", ":"))
    print("SEC_NPORT_IDENTITY_PASS", result["hash"], result["reportDate"], len(result["rows"]))
