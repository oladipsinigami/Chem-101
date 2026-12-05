#!/usr/bin/env python3
"""Ingest both MTH 101 PDFs into bank/mth101-bank.json and bank/mth101-manifest.json.

Sources:
  1. MTH 101 Mock Exam Question (with test questions).pdf
     - Section B (trigonometry), Section C (sequences-series), Section E (binomial-theorem)
  2. MTH 101 Mock Test with asterisk.pdf
     - Part I (set-theory-induction), Part II (quadratics-polynomials), Part III (partial-fractions)
"""

from __future__ import annotations

import hashlib
import html
import json
import re
from pathlib import Path

import fitz

ROOT = Path(__file__).resolve().parent.parent
PDF1_NAME = "MTH 101 Mock Exam Question (with test questions).pdf"
PDF2_NAME = "MTH 101 Mock Test with asterisk.pdf"

SUP_MAP = {
    "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
    "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
    "⁺": "+", "⁻": "−", "⁽": "(", "⁾": ")",
    "ⁿ": "n", "ˣ": "x", "ⁱ": "i", "ᶜ": "c", "ᵏ": "k", "ᴬ": "A", "ʸ": "y",
}
SUB_MAP = {
    "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4",
    "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
    "₊": "+", "₋": "−", "ₖ": "k", "ₙ": "n",
}

REF_OPTION_RE = re.compile(
    r"\b(all of the above|none of the above|none of these|both a and b|a and b|b and c|a and c|all of these|both \(?a\)? and \(?b\)?)\b",
    re.I,
)


def unicode_scripts_to_html(raw: str) -> str:
    """Escape HTML and convert Unicode super/subscript runs into <sup>/<sub> tags."""
    out: list[str] = []
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch in SUP_MAP:
            buf = []
            while i < n and raw[i] in SUP_MAP:
                buf.append(SUP_MAP[raw[i]])
                i += 1
            out.append(f"<sup>{html.escape(''.join(buf))}</sup>")
        elif ch in SUB_MAP:
            buf = []
            while i < n and raw[i] in SUB_MAP:
                buf.append(SUB_MAP[raw[i]])
                i += 1
            out.append(f"<sub>{html.escape(''.join(buf))}</sub>")
        else:
            out.append(html.escape(ch))
            i += 1
    return "".join(out)


def is_referential(options: list[str]) -> bool:
    return any(REF_OPTION_RE.search(opt) for opt in options)


# ---------------------------------------------------------------------------
# PDF 1: Stacked-fraction + superscript parser via PyMuPDF spans & drawings
# ---------------------------------------------------------------------------

def extract_pdf1_answers(doc: fitz.Document) -> dict[str, dict[int, str]]:
    """Parse Sections B, C, E answer keys from pages 26-27."""
    full = "\n".join(doc[i].get_text("text") for i in (25, 26))
    answers: dict[str, dict[int, str]] = {"B": {}, "C": {}, "E": {}}
    current = None
    tokens: list[str] = []
    for line in full.splitlines():
        s = line.strip()
        if s.startswith("Section B:"):
            current = "B"
            tokens = []
        elif s.startswith("Section C:"):
            current = "C"
            tokens = []
        elif s.startswith("Section E:"):
            current = "E"
            tokens = []
        elif current and not s.startswith("MTH 101 Mock") and not s.startswith("Page ") and s not in ("Q#", "Ans"):
            if re.fullmatch(r"\d+", s) or s in ("A", "B", "C", "D", "E"):
                tokens.append(s)
                if len(tokens) == 2 and tokens[0].isdigit() and tokens[1] in ("A", "B", "C", "D", "E"):
                    answers[current][int(tokens[0])] = tokens[1]
                    tokens = []
                elif len(tokens) >= 2:
                    tokens = [s] if s.isdigit() else []
    for sec in ("B", "C", "E"):
        if len(answers[sec]) != 50:
            raise RuntimeError(f"PDF 1 Section {sec}: expected 50 answers, found {len(answers[sec])}")
    return answers


def render_span_seq(spans: list[dict], base_size: float = 10.0) -> tuple[str, str]:
    """Convert ordered horizontal spans (handling smaller raised/lowered scripts) to (plain, html)."""
    if not spans:
        return "", ""
    spans = sorted(spans, key=lambda s: s["bbox"][0])
    # Determine median baseline y_mid among normal-sized spans
    normal = [s for s in spans if s["size"] >= base_size - 1.2] or spans
    base_y = sum((s["bbox"][1] + s["bbox"][3]) / 2 for s in normal) / len(normal)
    base_sz = max(s["size"] for s in normal)

    plain_parts: list[str] = []
    html_parts: list[str] = []
    idx = 0
    while idx < len(spans):
        s = spans[idx]
        txt = s["text"].replace("\u200b", "")
        if not txt:
            idx += 1
            continue
        yc = (s["bbox"][1] + s["bbox"][3]) / 2
        is_small = s["size"] <= base_sz * 0.87
        if is_small and yc < base_y - 1.5 and txt.strip():
            # Group consecutive superscripts
            sup_txt = txt
            while idx + 1 < len(spans):
                ns = spans[idx + 1]
                nyc = (ns["bbox"][1] + ns["bbox"][3]) / 2
                if ns["size"] <= base_sz * 0.87 and nyc < base_y - 1.5 and ns["text"].strip():
                    sup_txt += ns["text"].replace("\u200b", "")
                    idx += 1
                else:
                    break
            plain_parts.append(f"^{sup_txt.strip()}")
            html_parts.append(f"<sup>{unicode_scripts_to_html(sup_txt.strip())}</sup>")
        elif is_small and yc > base_y + 1.5 and txt.strip():
            sub_txt = txt
            while idx + 1 < len(spans):
                ns = spans[idx + 1]
                nyc = (ns["bbox"][1] + ns["bbox"][3]) / 2
                if ns["size"] <= base_sz * 0.87 and nyc > base_y + 1.5 and ns["text"].strip():
                    sub_txt += ns["text"].replace("\u200b", "")
                    idx += 1
                else:
                    break
            plain_parts.append(f"_{sub_txt.strip()}")
            html_parts.append(f"<sub>{unicode_scripts_to_html(sub_txt.strip())}</sub>")
        else:
            plain_parts.append(txt)
            html_parts.append(unicode_scripts_to_html(txt))
        idx += 1
    plain = re.sub(r" +", " ", "".join(plain_parts)).strip()
    rich = "".join(html_parts).strip()
    return plain, rich


def parse_pdf1_page_lines(page: fitz.Page, pno: int) -> list[dict]:
    """Reconstruct visual lines on a PDF 1 page, folding stacked fractions onto their baseline."""
    top_cut = 94 if pno == 0 else 40
    raw_spans: list[dict] = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                y0, y1 = span["bbox"][1], span["bbox"][3]
                if y0 < top_cut or y1 > 780:
                    continue
                if not span["text"].replace("\u200b", ""):
                    continue
                raw_spans.append({**span, "_used": False})

    # Collect horizontal fraction bars (ignore page header/footer rules > 260pt)
    bars = []
    for d in page.get_drawings():
        r = d["rect"]
        if (top_cut + 2) < r.y0 < 778 and r.height <= 2.5 and 3.5 <= r.width <= 260:
            bars.append(r)
    # Process wider fraction bars first so narrow √ vinculum bars don't steal their spans
    bars.sort(key=lambda r: (-r.width, r.y0, r.x0))

    # Attach numerator & denominator spans to each fraction bar
    frac_tokens: list[dict] = []
    for r in bars:
        num_spans = []
        den_spans = []
        for s in raw_spans:
            if s["_used"]:
                continue
            sx0, sy0, sx1, sy1 = s["bbox"]
            xc = (sx0 + sx1) / 2
            yc = (sy0 + sy1) / 2
            if not (r.x0 - 4 <= xc <= r.x1 + 4):
                continue
            # Fraction num/den centers are ~6-9pt from the bar; adjacent options are ~18-25pt away
            if r.y0 - 12.0 <= yc < r.y0 and sy1 <= r.y0 + 3.0:
                num_spans.append(s)
            elif r.y0 < yc <= r.y0 + 12.5 and sy0 >= r.y0 - 3.0:
                den_spans.append(s)
        if num_spans and den_spans:
            for s in num_spans + den_spans:
                s["_used"] = True
            num_p, num_h = render_span_seq(num_spans, base_size=9.5)
            den_p, den_h = render_span_seq(den_spans, base_size=9.5)
            frac_tokens.append({
                "bbox": (r.x0, r.y0 - 5.5, r.x1, r.y0 + 5.5),
                "size": 10.5,
                "plain": f"({num_p})/({den_p})" if (" " in num_p or "+" in num_p or "−" in num_p or " " in den_p or "+" in den_p or "−" in den_p) else f"{num_p}/{den_p}",
                "html": f'<span class="frac"><span class="num">{num_h}</span><span class="den">{den_h}</span></span>',
                "is_frac": True,
            })

    # Merge remaining spans + frac tokens into visual lines sorted by y-baseline
    items: list[dict] = []
    for s in raw_spans:
        if not s["_used"]:
            items.append({
                "bbox": s["bbox"],
                "size": s["size"],
                "text": s["text"],
                "is_frac": False,
            })
    items.extend(frac_tokens)

    # Group by y-center proximity (within 7.5pt) using greedy clustering
    items.sort(key=lambda it: ((it["bbox"][1] + it["bbox"][3]) / 2, it["bbox"][0]))
    lines: list[list[dict]] = []
    for it in items:
        yc = (it["bbox"][1] + it["bbox"][3]) / 2
        if not lines:
            lines.append([it])
            continue
        # Compare against baseline of normal-size items in last line
        last_line = lines[-1]
        base_items = [x for x in last_line if not x["is_frac"] and x["size"] >= 9.0] or last_line
        ref_y = sum((x["bbox"][1] + x["bbox"][3]) / 2 for x in base_items) / len(base_items)
        if abs(yc - ref_y) <= 7.5:
            last_line.append(it)
        else:
            lines.append([it])

    rendered_lines: list[dict] = []
    for group in lines:
        group.sort(key=lambda it: it["bbox"][0])
        # Render segments between frac tokens so superscripts attach properly inside text segments
        plain_out: list[str] = []
        html_out: list[str] = []
        text_buf: list[dict] = []
        for it in group:
            if it["is_frac"]:
                if text_buf:
                    p, h = render_span_seq(text_buf, base_size=10.0)
                    plain_out.append(p)
                    html_out.append(h)
                    text_buf = []
                plain_out.append(it["plain"])
                html_out.append(it["html"])
            else:
                text_buf.append(it)
        if text_buf:
            p, h = render_span_seq(text_buf, base_size=10.0)
            plain_out.append(p)
            html_out.append(h)

        # Smart join keeping space around fractions unless punctuation
        plain_str = ""
        html_str = ""
        for p, h in zip(plain_out, html_out):
            if not p and not h:
                continue
            if not plain_str:
                plain_str, html_str = p, h
            elif p.startswith((".", ",", "?", ")", "]", ";", ":")):
                plain_str += p
                html_str += h
            elif plain_str.endswith(("(", "[", "=")):
                plain_str += p
                html_str += h
            else:
                plain_str += " " + p
                html_str += " " + h

        plain_str = re.sub(r"\s+", " ", plain_str).strip()
        html_str = re.sub(r" +", " ", html_str).strip()
        if plain_str:
            rendered_lines.append({"x0": group[0]["bbox"][0], "plain": plain_str, "html": html_str})
    return rendered_lines


def ingest_pdf1() -> list[dict]:
    doc = fitz.open(ROOT / PDF1_NAME)
    answers = extract_pdf1_answers(doc)
    section_topics = {
        "B": "trigonometry",
        "C": "sequences-series",
        "E": "binomial-theorem",
    }
    section_re = re.compile(r"^SECTION\s+([BCE])\b")
    q_re = re.compile(r"^(\d+)\.\s*(.*)$")
    opt_re = re.compile(r"^([A-E])\.\s*(.*)$")

    all_lines: list[dict] = []
    for pno in range(len(doc)):
        page_lines = parse_pdf1_page_lines(doc[pno], pno)
        for ln in page_lines:
            if ln["plain"].startswith("COMPLETE VERIFIED ANSWER KEY"):
                break
            all_lines.append(ln)
        else:
            continue
        break

    items: list[dict] = []
    cur_sec: str | None = None
    cur_q: dict | None = None
    cur_opt: int | None = None

    def flush_q():
        nonlocal cur_q, cur_opt
        if cur_q and cur_sec:
            qnum = cur_q["num"]
            ans_letter = answers[cur_sec].get(qnum)
            if not ans_letter:
                raise RuntimeError(f"PDF 1 Section {cur_sec} Q{qnum}: missing answer key")
            ans_idx = ord(ans_letter) - ord("A")
            opts = cur_q["options"]
            if len(opts) < 4 or ans_idx >= len(opts):
                raise RuntimeError(f"PDF 1 Section {cur_sec} Q{qnum}: invalid option count ({len(opts)}) for answer {ans_letter}")
            items.append({
                "source": PDF1_NAME,
                "source_ref": f"Sec{cur_sec}-Q{qnum}",
                "topic": section_topics[cur_sec],
                "stem": "\n".join(cur_q["stem_p"]).strip(),
                "stem_html": "<br>".join(cur_q["stem_h"]).strip(),
                "options": [" ".join(o["p"]).strip() for o in opts],
                "options_html": [" ".join(o["h"]).strip() for o in opts],
                "answer": ans_idx,
                "option_shuffle": not is_referential([" ".join(o["p"]).strip() for o in opts]),
            })
        cur_q = None
        cur_opt = None

    for ln in all_lines:
        p, h = ln["plain"], ln["html"]
        ms = section_re.match(p)
        if ms:
            flush_q()
            cur_sec = ms.group(1)
            continue
        if cur_sec is None:
            continue
        if p == "FUNCTIONS":  # wrapped line of SECTION B heading
            continue
        mq = q_re.match(p)
        if mq and ln["x0"] < 62:
            flush_q()
            # strip leading "N." from html
            hq = re.sub(r"^\d+\.\s*", "", h)
            cur_q = {
                "num": int(mq.group(1)),
                "stem_p": [mq.group(2).strip()] if mq.group(2).strip() else [],
                "stem_h": [hq.strip()] if hq.strip() else [],
                "options": [],
            }
            continue
        mo = opt_re.match(p)
        if mo and cur_q is not None and ln["x0"] < 75:
            ho = re.sub(r"^[A-E]\.\s*", "", h)
            cur_q["options"].append({
                "p": [mo.group(2).strip()] if mo.group(2).strip() else [],
                "h": [ho.strip()] if ho.strip() else [],
            })
            cur_opt = len(cur_q["options"]) - 1
            continue
        if cur_q is not None:
            if cur_opt is not None:
                cur_q["options"][cur_opt]["p"].append(p)
                cur_q["options"][cur_opt]["h"].append(h)
            else:
                cur_q["stem_p"].append(p)
                cur_q["stem_h"].append(h)

    flush_q()
    return items


# ---------------------------------------------------------------------------
# PDF 2: MTH 101 Mock Test with asterisk.pdf
# ---------------------------------------------------------------------------

def extract_pdf2_answers(doc: fitz.Document) -> dict[int, str]:
    """Extract answers 1..126 from pages 20-22, fixing the PDF print typo '*59 D' -> 69 D."""
    full = "\n".join(doc[i].get_text("text").replace("\u200b", "") for i in (19, 20, 21))
    key_idx = full.find("VERIFIED ANSWER KEY")
    if key_idx < 0:
        raise RuntimeError("PDF 2 missing VERIFIED ANSWER KEY")
    lines = [ln.strip() for ln in full[key_idx:].splitlines() if ln.strip()]

    answers: dict[int, str] = {}
    i = 0
    while i < len(lines) - 1:
        tok = lines[i].lstrip("*")
        nxt = lines[i + 1].strip()
        if re.fullmatch(r"\d+", tok) and nxt in ("A", "B", "C", "D", "E"):
            qnum = int(tok)
            # In PDF 2 Part II column 2, row after *68 is misprinted as *59 D instead of *69 D.
            if qnum == 59 and 59 in answers and 68 in answers and 69 not in answers:
                qnum = 69
            answers[qnum] = nxt
            i += 2
        else:
            i += 1

    missing = [n for n in range(1, 127) if n not in answers]
    if missing:
        raise RuntimeError(f"PDF 2 missing answer keys for: {missing}")
    return answers


def topic_for_pdf2(qnum: int) -> str:
    if qnum <= 50:
        return "set-theory-induction"
    if qnum <= 101:
        return "quadratics-polynomials"
    return "partial-fractions"


def ingest_pdf2() -> list[dict]:
    doc = fitz.open(ROOT / PDF2_NAME)
    answers = extract_pdf2_answers(doc)

    raw_lines: list[str] = []
    for pno in range(len(doc)):
        text = doc[pno].get_text("text").replace("\u200b", "")
        for ln in text.splitlines():
            s = ln.strip()
            if not s:
                continue
            if "VERIFIED ANSWER KEY" in s:
                raw_lines.append("__END__")
                break
            raw_lines.append(s)
        if raw_lines and raw_lines[-1] == "__END__":
            raw_lines.pop()
            break

    q_re = re.compile(r"^(\d+)\.\s*\*?\s*(.*)$")
    opt_re = re.compile(r"^([A-E])\.\s*(.*)$")
    skip_re = re.compile(
        r"^(MTH 101:|COMPREHENSIVE MOCK TEST|MATHEMATICAL INDUCTION|POLYNOMIALS &|Instructions:|question bank and have been corrected|PART [I|V]+:|QUADRATIC EQUATIONS AND$|PARTIAL FRACTIONS|POLYNOMIALS \(Questions|126\)$)",
        re.I,
    )

    items: list[dict] = []
    cur_q: dict | None = None
    cur_opt: int | None = None

    def flush_q():
        nonlocal cur_q, cur_opt
        if cur_q:
            qnum = cur_q["num"]
            ans_letter = answers[qnum]
            ans_idx = ord(ans_letter) - ord("A")
            opts = [" ".join(o).strip() for o in cur_q["options"]]
            if len(opts) < 4 or ans_idx >= len(opts):
                raise RuntimeError(f"PDF 2 Q{qnum}: invalid option count {len(opts)} for {ans_letter}")
            stem_plain = " ".join(cur_q["stem"]).strip()
            items.append({
                "source": PDF2_NAME,
                "source_ref": f"Q{qnum}",
                "topic": topic_for_pdf2(qnum),
                "stem": stem_plain,
                "stem_html": unicode_scripts_to_html(stem_plain),
                "options": opts,
                "options_html": [unicode_scripts_to_html(o) for o in opts],
                "answer": ans_idx,
                "option_shuffle": not is_referential(opts),
            })
        cur_q = None
        cur_opt = None

    for s in raw_lines:
        if skip_re.match(s):
            continue
        if s.startswith("question. (Note: Questions marked"):
            continue
        if s.startswith("POLYNOMIALS & PARTIAL"):
            continue
        if s.startswith("PART I:") or s.startswith("PART II:") or s.startswith("PART III:"):
            continue
        mq = q_re.match(s)
        if mq:
            qnum = int(mq.group(1))
            if 1 <= qnum <= 126:
                flush_q()
                stem_part = mq.group(2).strip()
                cur_q = {"num": qnum, "stem": [stem_part] if stem_part else [], "options": []}
                continue
        mo = opt_re.match(s)
        if mo and cur_q is not None:
            opt_part = mo.group(2).strip()
            cur_q["options"].append([opt_part] if opt_part else [])
            cur_opt = len(cur_q["options"]) - 1
            continue
        if cur_q is not None:
            if cur_opt is not None:
                cur_q["options"][cur_opt].append(s)
            else:
                cur_q["stem"].append(s)

    flush_q()
    return items


def build() -> None:
    p1_items = ingest_pdf1()
    p2_items = ingest_pdf2()
    combined = p2_items + p1_items

    deduped: list[dict] = []
    seen_stems: set[str] = set()
    duplicates = 0
    for item in combined:
        key = re.sub(r"\s+", " ", item["stem"].strip().lower())
        if key in seen_stems:
            duplicates += 1
            continue
        seen_stems.add(key)
        deduped.append(item)

    bank: list[dict] = []
    for idx, item in enumerate(deduped, start=1):
        # Assert zero PUA characters
        for text in [item["stem"], *item["options"]]:
            for ch in text:
                if 0xE000 <= ord(ch) <= 0xF8FF:
                    raise RuntimeError(f"PUA character {hex(ord(ch))} remained in {item['source_ref']}")
        bank.append({
            "id": f"MTH101-{idx:03d}",
            "source": item["source"],
            "topic": item["topic"],
            "stem": item["stem"],
            "stem_html": item["stem_html"],
            "options": item["options"],
            "options_html": item["options_html"],
            "answer": item["answer"],
            "option_shuffle": item["option_shuffle"],
        })

    topics_count: dict[str, int] = {}
    opt_counts: dict[str, int] = {}
    for it in bank:
        topics_count[it["topic"]] = topics_count.get(it["topic"], 0) + 1
        k = str(len(it["options"]))
        opt_counts[k] = opt_counts.get(k, 0) + 1

    canonical = json.dumps(bank, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sha256 = hashlib.sha256(canonical).hexdigest()
    manifest = {
        "manifest_version": "2.0",
        "course": "MTH 101",
        "sources": [PDF2_NAME, PDF1_NAME],
        "bank_version": sha256[:8],
        "sha256": sha256,
        "items": len(bank),
        "drawable": len(bank),
        "pdf1_count": len(p1_items),
        "pdf2_count": len(p2_items),
        "duplicates_removed": duplicates,
        "topics": topics_count,
        "option_counts": opt_counts,
    }

    (ROOT / "bank" / "mth101-bank.json").write_text(
        json.dumps(bank, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (ROOT / "bank" / "mth101-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    build()
