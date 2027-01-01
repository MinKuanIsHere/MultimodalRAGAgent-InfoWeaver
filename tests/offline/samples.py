"""Builders for the fictional files of these tests."""
import io
import subprocess

from PIL import Image, ImageDraw


def picture(size=(320, 200), form="PNG", exif=None) -> bytes:
    image = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(image)
    for x in range(0, size[0], 40):
        for y in range(0, size[1], 40):
            draw.ellipse((x, y, x + 36, y + 30), outline="navy", fill=((x + y) % 255, 90, 160))
    out = io.BytesIO()
    image.save(out, form, **({"exif": exif} if exif else {}))
    return out.getvalue()


def text_line(text: str, x: int, y: int, size: int = 11, font: str = "F1") -> str:
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    return f"BT /{font} {size} Tf {x} {y} Td ({escaped}) Tj ET"


def paragraph(top: int, lines: int = 8, text: str = "The lighthouse keeper writes the weather down every morning.") -> str:
    return "\n".join(text_line(text, 72, top - 14 * i) for i in range(lines))


def make_pdf(pages: list[dict]) -> bytes:
    """A PDF from pages with `content` (drawing commands), `image` (JPEG, drawn as /Im) and `fields`."""
    objects: list[bytes] = [b"", b"", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
                            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"]

    def add(data: bytes) -> int:
        objects.append(data)
        return len(objects)

    def stream(head: str, data: bytes) -> int:
        return add(f"<< {head} /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream")

    def references(numbers: list[int]) -> str:
        return " ".join(f"{number} 0 R" for number in numbers)

    kids, all_fields = [], []
    for page in pages:
        resources = "/Font << /F1 3 0 R /F2 4 0 R >>"
        if page.get("image"):
            width, height = Image.open(io.BytesIO(page["image"])).size
            image = stream(f"/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB "
                           "/BitsPerComponent 8 /Filter /DCTDecode", page["image"])
            resources += f" /XObject << /Im {image} 0 R >>"
        fields = [add(f"<< /Type /Annot /Subtype /Widget {field} /F 4 >>".encode()) for field in page.get("fields", [])]
        all_fields += fields
        content = stream("", page.get("content", "").encode("latin-1"))
        kids.append(add(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content} 0 R "
                        f"/Resources << {resources} >> /Annots [{references(fields)}] >>".encode()))
    form = f"/AcroForm << /Fields [{references(all_fields)}] /DA (/F1 10 Tf) >>" if all_fields else ""
    objects[0] = f"<< /Type /Catalog /Pages 2 0 R {form} >>".encode()
    objects[1] = f"<< /Type /Pages /Count {len(kids)} /Kids [{references(kids)}] >>".encode()

    out, offsets = bytearray(b"%PDF-1.7\n"), []
    for number, data in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + data + b"\nendobj\n"
    start = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets)
    out += f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF".encode()
    return bytes(out)


def make_media(path, *inputs: str, video: str | None = None, audio: str | None = None, args: tuple[str, ...] = ()) -> bytes:
    """Encode with ffmpeg from generated inputs."""
    command = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y"]
    for item in inputs:
        command += ["-f", "lavfi", "-i", item]
    if video:
        command += ["-filter_complex", video, "-map", "[v]", "-pix_fmt", "yuv420p"]
    if audio:
        command += ["-map", audio]
    subprocess.run([*command, *args, str(path)], check=True)
    return path.read_bytes()
