"""Uploaded bills → images a chat model accepts.

Sarvam's chat API takes inline images only (a PDF is refused with 400), so PDF pages are
rendered and iPhone HEIC photos are converted. JPEG, PNG and WebP pass through untouched.
"""

from __future__ import annotations

import base64
import io

import pypdfium2 as pdfium
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener()

PASS_THROUGH = {"image/jpeg", "image/png", "image/webp"}
MAX_PDF_PAGES = 10
MAX_SIDE = 2000


class UnreadableFile(ValueError):
    pass


def _jpeg(img: Image.Image) -> str:
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((MAX_SIDE, MAX_SIDE))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=88)
    return base64.b64encode(buf.getvalue()).decode()


def as_model_images(mime: str, b64: str) -> list[tuple[str, str]]:
    """[(mime, base64)] – one per page for a PDF."""
    if mime in PASS_THROUGH:
        return [(mime, b64)]
    data = base64.b64decode(b64)
    try:
        if mime != "application/pdf":
            return [("image/jpeg", _jpeg(Image.open(io.BytesIO(data))))]
        pdf = pdfium.PdfDocument(data)
        try:
            if len(pdf) > MAX_PDF_PAGES:
                # The total is usually on the last page, so a silent cut could misread it.
                raise UnreadableFile(f"The PDF has more than {MAX_PDF_PAGES} pages")
            out = []
            for page in pdf:
                scale = min(150 / 72, MAX_SIDE / max(page.get_size()))
                out.append(("image/jpeg", _jpeg(page.render(scale=scale).to_pil())))
            return out
        finally:
            pdf.close()
    except (pdfium.PdfiumError, OSError) as e:
        raise UnreadableFile("Could not open the file") from e
