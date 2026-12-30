"""A small PDF writer for statements (D-118): A4 pages of text and rules in the standard
Helvetica fonts, which every PDF reader has, so no font is embedded and no dependency added.

Text is encoded in WinAnsi (cp1252); characters outside it are replaced. Coordinates are
points from the top left of the page.
"""

from dataclasses import dataclass, field

WIDTH, HEIGHT = 595.28, 841.89  # A4 in points

# Helvetica widths (1/1000 em) for cp1252 32..255, from the standard AFM metrics.
_HELVETICA = (
    [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278]
    + [556] * 10
    + [278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500]
    + [667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278]
    + [278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222]
    + [833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334]
    + [584, 350]
)
_BOLD = (
    [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278]
    + [556] * 10
    + [333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556]
    + [722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333]
    + [278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278]
    + [889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389]
    + [584, 350]
)


def _encode(value: str) -> bytes:
    return value.replace("\u2022", "*").encode("cp1252", errors="replace")


def text_width(value: str, size: float, bold: bool = False) -> float:
    table = _BOLD if bold else _HELVETICA
    total = 0
    for byte in _encode(value):
        index = byte - 32
        total += table[index] if 0 <= index < len(table) else 556
    return total * size / 1000


def _escape(raw: bytes) -> bytes:
    return raw.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)")


@dataclass
class Page:
    ops: list[bytes] = field(default_factory=list)

    def text(
        self,
        x: float,
        y: float,
        value: str,
        size: float = 10,
        bold: bool = False,
        align: str = "left",
        grey: float = 0.0,
    ) -> None:
        if align == "right":
            x -= text_width(value, size, bold)
        font = b"/F2" if bold else b"/F1"
        self.ops.append(
            b"BT %s %.2f Tf %.3f g %.2f %.2f Td (%s) Tj ET"
            % (font, size, grey, x, HEIGHT - y, _escape(_encode(value)))
        )

    def rule(self, x1: float, y: float, x2: float, width: float = 0.5, grey: float = 0.7) -> None:
        self.ops.append(
            b"%.3f G %.2f w %.2f %.2f m %.2f %.2f l S"
            % (grey, width, x1, HEIGHT - y, x2, HEIGHT - y)
        )


@dataclass
class Document:
    title: str
    pages: list[Page] = field(default_factory=list)

    def page(self) -> Page:
        page = Page()
        self.pages.append(page)
        return page

    def render(self) -> bytes:
        objects: list[bytes] = []

        def add(body: bytes) -> int:
            objects.append(body)
            return len(objects)

        catalog = add(b"")
        pages_ref = add(b"")
        font = b"<< /Type /Font /Subtype /Type1 /BaseFont /%s /Encoding /WinAnsiEncoding >>"
        regular = add(font % b"Helvetica")
        bold = add(font % b"Helvetica-Bold")
        kids = []
        for page in self.pages or [Page()]:
            stream = b"\n".join(page.ops)
            content = add(b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream))
            kids.append(
                add(
                    b"<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2f %.2f] "
                    b"/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> /Contents %d 0 R >>"
                    % (pages_ref, WIDTH, HEIGHT, regular, bold, content)
                )
            )
        objects[catalog - 1] = b"<< /Type /Catalog /Pages %d 0 R >>" % pages_ref
        objects[pages_ref - 1] = b"<< /Type /Pages /Kids [%s] /Count %d >>" % (
            b" ".join(b"%d 0 R" % k for k in kids),
            len(kids),
        )
        info = add(b"<< /Title (%s) /Producer (Afterglow) >>" % _escape(_encode(self.title)))
        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []
        for number, body in enumerate(objects, start=1):
            offsets.append(len(out))
            out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
        xref = len(out)
        out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
        for offset in offsets:
            out += b"%010d 00000 n \n" % offset
        out += b"trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (
            len(objects) + 1,
            catalog,
            info,
            xref,
        )
        return bytes(out)
