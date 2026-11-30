"""Build base44/shared/crs/handbookText.js from the OECD CRS Implementation Handbook PDF.

Splits the Handbook into passages (numbered paragraphs 1-297, FAQs, figures, tables) for the
Classification Studio's Handbook assistant. Needs poppler's pdftotext.

Usage (from the app root):
  curl -sS -o /tmp/hb.pdf "<HANDBOOK_URL from base44/shared/crs/references.js>"
  pdftotext -layout /tmp/hb.pdf /tmp/hb.txt
  python3 scripts/build-handbook-text.py /tmp/hb.txt base44/shared/crs/handbookIndex.js base44/shared/crs/handbookText.js
"""
import json
import re
import sys

txt_path, index_path, out_path = sys.argv[1:4]
pages = open(txt_path, encoding="utf-8").read().split("\f")
index_src = open(index_path, encoding="utf-8").read()


def load_map(name):
    body = re.search(name + r"\s*=\s*(\{.*?\});", index_src, re.S).group(1)
    return {k.strip('"'): int(v) for k, v in re.findall(r'("?[\w-]+"?)\s*:\s*(\d+)', body)}


PARA_PAGES = {int(k): v for k, v in load_map("PARAGRAPH_PAGES").items()}
FIG_PAGES = {int(k): v for k, v in load_map("FIGURE_PAGES").items()}
TAB_PAGES = {int(k): v for k, v in load_map("TABLE_PAGES").items()}
FAQ_PAGES = load_map("FAQ_PAGES")

NOISE = re.compile(r"^(©\s*OECD.*|Implementation\s+Handbook|Implementation|Handbook|Standard for Automatic Exchange of Financial Account Information in Tax Matters.*|\d{1,3})$")
MARGIN = re.compile(r"^(CRS|CAA|MCAA|Com|C\s*om|p\.|pp\.|-|–|\d|Section|Annex|para|FAQ|and|Part)", re.I)
REF_ONLY = re.compile(r"^((CRS|CAA|MCAA|Com|C\s*om)\s*(p|pp)\.?\s*[\d\s,–-]*|[-–]\s*\d+,?|\d+\s*[-–]\s*\d+,?|p\.\s*\d+.*|pp\.\s*\d+.*|Com|CRS)$", re.I)


def clean_line(line):
    # Left-hand margin (even pages): a short reference prefix, a 4+ space gap, then the body text.
    m = re.match(r"^(\s*)(\S.{0,26}?)(\s{4,})(\S.*)$", line)
    if m and MARGIN.match(m.group(2).strip()) and REF_ONLY.match(m.group(2).strip().rstrip(",")):
        line = " " * (len(m.group(1)) + len(m.group(2)) + len(m.group(3))) + m.group(4)
    if REF_ONLY.match(line.strip()):
        return ""
    # Right-hand margin reference column: a 4+ space gap, then a short reference tail.
    m = re.search(r"^(.*?\S)(\s{4,})(\S.*)$", line)
    if m and len(m.group(1)) >= 40 and len(m.group(3)) <= 28 and MARGIN.match(m.group(3).strip()):
        line = m.group(1)
    elif m is None and len(line) - len(line.lstrip()) >= 60 and MARGIN.match(line.strip()):
        return ""
    return line.rstrip()


clean_pages = [[s for s in (clean_line(l).strip() for l in p.split("\n")) if not NOISE.match(s)] for p in pages]
stream = [(i + 1, s) for i, lines in enumerate(clean_pages) for s in lines]

PARA_START = re.compile(r"^(\d{1,3})\.\s+(\S.*)?$")
HEADING = re.compile(r"^(Part [IVX]+|[A-H]\.\s+[A-Z][^.]{3,80}|Section [IVX]+.*|Annex.*|Chapter.*)$")
passages, cur, section, expected = [], None, "", 1
FAQ_START_PAGE = min(FAQ_PAGES.values())
for page, s in stream:
    if page >= FAQ_START_PAGE - 1:
        break
    if HEADING.match(s) and len(s) < 90:
        section = s
    m = PARA_START.match(s)
    if m:
        n = int(m.group(1))
        if expected <= n <= expected + 3 and n in PARA_PAGES and abs(PARA_PAGES[n] - page) <= 1:
            if cur:
                passages.append(cur)
            cur = {"ref": f"¶{n}", "kind": "paragraph", "num": n, "page": PARA_PAGES[n], "section": section, "lines": [m.group(2) or ""]}
            expected = n + 1
            continue
    if cur is not None:
        cur["lines"].append(s)
if cur:
    passages.append(cur)

# A paragraph whose number shared a line with a margin reference gets merged into the previous one: split it out.
fixed = []
for p in passages:
    txt = "\n".join(p["lines"])
    nxt = p["num"] + 1
    m = re.search(r"(?:^|\s)" + str(nxt) + r"\.\s{2,}(\S)", txt)
    if m and nxt in PARA_PAGES and not any(q["num"] == nxt for q in passages):
        head = re.sub(r"\S+\s+p\.\s*\d+\s+and\s*$", "", txt[:m.start()])
        tail = re.sub(r"^\s*" + str(nxt) + r"\.\s+", "", txt[m.start():])
        fixed += [{**p, "lines": [head]}, {**p, "ref": f"¶{nxt}", "num": nxt, "page": PARA_PAGES[nxt], "lines": [tail]}]
    else:
        fixed.append(p)
passages = fixed

faq_by_page = {}
for k, pg in FAQ_PAGES.items():
    faq_by_page.setdefault(pg, []).append(k)
for k, pg in FAQ_PAGES.items():
    text = " ".join(clean_pages[pg - 1])
    if len(faq_by_page[pg]) > 1:
        text = f"(Page shared with FAQs {', '.join(faq_by_page[pg])}) " + text
    passages.append({"ref": f"FAQ {k}", "kind": "faq", "num": k, "page": pg, "section": "Frequently asked questions", "lines": [text]})
for n, pg in FIG_PAGES.items():
    passages.append({"ref": f"Figure {n}", "kind": "figure", "num": n, "page": pg, "section": "", "lines": [" ".join(clean_pages[pg - 1])]})
for n, pg in TAB_PAGES.items():
    passages.append({"ref": f"Table {n}", "kind": "table", "num": n, "page": pg, "section": "", "lines": [" ".join(clean_pages[pg - 1])]})


def join(lines):
    t = " ".join(l for l in lines if l)
    t = re.sub(r"(\w)-\s+(\w)", r"\1\2", t)
    t = re.sub(r"Standard for Automatic Exchange of Financial Account Information in Tax Matters", " ", t)
    t = re.sub(r"\b(?:CRS|Com|CAA|MCAA)\s+pp?\.\s*\d+(?:\s*[-–]\s*\d+)?(?:\s*(?:,|and)\s*(?:\d+(?:\s*[-–]\s*\d+)?)?)*,?", " ", t)
    t = re.sub(r"^Handbook\s+", "", t.strip())
    t = re.sub(r"\s*\\?nAnnex I CRS-related Frequently Asked Questions\\?n\s*", " ", t)
    return re.sub(r"\s+", " ", t).strip()[:9000]


out = [{"ref": p["ref"], "kind": p["kind"], "num": p["num"], "page": p["page"], "section": re.sub(r"\s+", " ", p["section"]).strip(), "text": join(p["lines"])} for p in passages]
paras = [p for p in out if p["kind"] == "paragraph"]
missing = sorted(set(PARA_PAGES) - {p["num"] for p in paras})
if missing:
    sys.exit(f"Missing paragraphs: {missing}")

head = ("// Classification Studio — text of the OECD CRS Implementation Handbook (2nd edition), split into passages.\n"
        "// Generated by scripts/build-handbook-text.py (pdftotext -layout; margin references and page furniture removed).\n"
        "// Paragraph pages match handbookIndex.js. Used only by backend functions (the Handbook assistant): do not import it in the browser.\n"
        "// Each passage: { ref, kind: 'paragraph'|'faq'|'figure'|'table', num, page (PDF page), section, text }.\n")
with open(out_path, "w", encoding="utf-8") as f:
    f.write(head + "export const HANDBOOK_PASSAGES = " + json.dumps(out, ensure_ascii=False, separators=(",", ":")) + ";\n")
print(f"{len(out)} passages, {len(paras)} paragraphs, {sum(len(p['text']) for p in out)} characters")
