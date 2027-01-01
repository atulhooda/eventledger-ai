"""Live check of bill reading on made-up bills: photo (JPEG, HEIC), two-page PDF, UPI screenshot.

LLM_PROVIDER=sarvam SARVAM_API_KEY=... python -m evals.receipts
"""

from __future__ import annotations

import base64
import io
import json
import time

from PIL import Image, ImageDraw, ImageFont

from app.ai.llm import configured_provider
from app.ai.receipts import EXTRACT_SCHEMA, PROMPT
from app.core.config import get_settings

INVOICE = ["SHREE TEST CATERERS", "GSTIN: 27ABCDE1234F1Z5", "TAX INVOICE  No. STC/118",
           "Date: 05/12/2026", "", "Dinner buffet 250 x 480     1,20,000",
           "Welcome drinks                15,000", "Sub total                   1,35,000",
           "GST 5%                         6,750", "GRAND TOTAL            Rs 1,41,750"]  # fmt: skip
UPI = ["Paid to", "Test Decorators", "Rs 24,500", "28 December 2026, 6:42 pm",
       "UPI transaction ID", "636214587123", "Google Pay"]  # fmt: skip


def page(lines: list[str], tilt: float = 0) -> Image.Image:
    img = Image.new("RGB", (900, 1200), "white")
    d, font = ImageDraw.Draw(img), ImageFont.load_default(34)
    for i, line in enumerate(lines):
        d.text((60, 70 + i * 62), line, fill="black", font=font)
    return img.rotate(tilt, fillcolor="grey")


def save(img: Image.Image, fmt: str, **kw: object) -> bytes:
    buf = io.BytesIO()
    img.save(buf, fmt, **kw)
    return buf.getvalue()


def main() -> None:
    prov = configured_provider(get_settings())
    assert prov is not None, "no key"
    inv = {"total_amount": 141750, "tax_amount": 6750, "invoice_date": "2026-12-05",
           "invoice_number": "STC/118", "gstin": "27ABCDE1234F1Z5"}  # fmt: skip
    upi = {
        "document_type": "payment_screenshot",
        "total_amount": 24500,
        "invoice_date": "2026-12-28",
    }
    for label, mime, data, want in (
        ("photo jpg, tilted", "image/jpeg", save(page(INVOICE, 4), "JPEG", quality=60), inv),
        ("iphone heic", "image/heic", save(page(INVOICE), "HEIF"), inv),
        ("pdf, total on page 2", "application/pdf",
         save(page(INVOICE[:7]), "PDF", save_all=True, append_images=[page(INVOICE[7:])]), inv),
        ("upi screenshot webp", "image/webp", save(page(UPI), "WEBP"), upi),
    ):  # fmt: skip
        t0 = time.monotonic()
        res = prov.generate(
            system="You extract structured data from bills. Output JSON only.",
            contents=[{"role": "user", "parts": [
                {"inlineData": {"mimeType": mime, "data": base64.b64encode(data).decode()}},
                {"text": PROMPT.format(categories="Catering, Decoration, Venue, Other")}]}],
            json_schema=EXTRACT_SCHEMA,
        )  # fmt: skip
        got = json.loads(res.text)
        bad = {k: (v, got.get(k)) for k, v in want.items() if got.get(k) != v}
        print(f"{label}: {'OK' if not bad else f'WRONG {bad}'} | {time.monotonic() - t0:.1f}s "
              f"{res.input_tokens} in {res.output_tokens} out")  # fmt: skip


if __name__ == "__main__":
    main()
