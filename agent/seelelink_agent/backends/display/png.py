"""Tiny PNG decoder (8-bit, non-interlaced).

The agent must stay dependency free, and the desktop client happily sends
PNG, so we decode the subset we need: colour types 0/2/4/6, bit depth 8,
filter methods 0-4.
"""

import io
import struct
import zlib

try:  # optional fast path — Pillow is present on most distros, but not required
    from PIL import Image as _PilImage
except Exception:  # pragma: no cover - depends on host image
    _PilImage = None

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


class PngError(ValueError):
    pass


def decode_png(data):
    """Decode PNG bytes into ``(width, height, rgb_bytes)``."""
    if not data.startswith(PNG_SIGNATURE):
        raise PngError("not a PNG")

    if _PilImage is not None:
        try:
            with _PilImage.open(io.BytesIO(data)) as im:
                rgb = im.convert("RGB")
                return rgb.size[0], rgb.size[1], rgb.tobytes()
        except Exception as exc:
            raise PngError("invalid png: %s" % exc)

    pos = len(PNG_SIGNATURE)
    width = height = bit_depth = colour_type = interlace = None
    idat = bytearray()

    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos:pos + 4])[0]
        chunk_type = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if chunk_type == b"IHDR":
            width, height, bit_depth, colour_type, _comp, _filt, interlace = struct.unpack(
                ">IIBBBBB", chunk
            )
        elif chunk_type == b"IDAT":
            idat += chunk
        elif chunk_type == b"IEND":
            break

    if width is None:
        raise PngError("missing IHDR")
    if bit_depth != 8:
        raise PngError("only 8-bit PNG supported (got %s)" % bit_depth)
    if interlace:
        raise PngError("interlaced PNG not supported")

    channels = {0: 1, 2: 3, 4: 2, 6: 4}.get(colour_type)
    if channels is None:
        raise PngError("unsupported colour type %s" % colour_type)

    raw = zlib.decompress(bytes(idat))
    stride = width * channels
    out = bytearray(height * stride)
    prev = bytearray(stride)
    src = 0

    for y in range(height):
        filter_type = raw[src]
        src += 1
        line = bytearray(raw[src:src + stride])
        src += stride
        if filter_type == 1:      # Sub
            for x in range(channels, stride):
                line[x] = (line[x] + line[x - channels]) & 0xFF
        elif filter_type == 2:    # Up
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 0xFF
        elif filter_type == 3:    # Average
            for x in range(stride):
                left = line[x - channels] if x >= channels else 0
                line[x] = (line[x] + ((left + prev[x]) >> 1)) & 0xFF
        elif filter_type == 4:    # Paeth
            for x in range(stride):
                left = line[x - channels] if x >= channels else 0
                up = prev[x]
                up_left = prev[x - channels] if x >= channels else 0
                p = left + up - up_left
                pa, pb, pc = abs(p - left), abs(p - up), abs(p - up_left)
                if pa <= pb and pa <= pc:
                    predictor = left
                elif pb <= pc:
                    predictor = up
                else:
                    predictor = up_left
                line[x] = (line[x] + predictor) & 0xFF
        elif filter_type != 0:
            raise PngError("unknown filter %s" % filter_type)
        out[y * stride:(y + 1) * stride] = line
        prev = line

    if colour_type == 2:
        return width, height, bytes(out)

    rgb = bytearray(width * height * 3)
    if colour_type == 6:
        for i in range(width * height):
            rgb[i * 3:i * 3 + 3] = out[i * 4:i * 4 + 3]
    elif colour_type == 4:
        for i in range(width * height):
            value = out[i * 2]
            rgb[i * 3:i * 3 + 3] = bytes([value, value, value])
    else:  # colour_type == 0
        for i in range(width * height):
            value = out[i]
            rgb[i * 3:i * 3 + 3] = bytes([value, value, value])
    return width, height, bytes(rgb)