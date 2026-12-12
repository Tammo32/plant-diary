#!/usr/bin/env python3
"""Build Plant Diary's page: app.jsx -> app.js (compiled, no Babel needed in the
browser) and index.html (with a light + dark colour palette).

Each hex colour in app.jsx is swapped for a CSS variable. Its dark-mode value
depends on how that occurrence is used: text colours get lighter, background /
border colours get darker, bright pink accents and shadows stay as they are.
"""
import colorsys
import os
import re
import subprocess
import sys
import tempfile

# Run from anywhere: python src/build.py
HERE = os.path.dirname(os.path.abspath(__file__))   # src/
ROOT = os.path.dirname(HERE)                          # the app folder
SRC = os.path.join(HERE, "app.jsx")
HEX = re.compile(r"#([0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{4}|[0-9A-Fa-f]{3})\b")
KEEP = {"140e11"}  # crop frame: dark in both themes


def parse(h):
    h = h.lower()
    if len(h) in (3, 4):
        h = "".join(c * 2 for c in h)
    rgb, a = h[:6], h[6:]
    r, g, b = (int(rgb[i:i + 2], 16) / 255 for i in (0, 2, 4))
    return rgb, a, colorsys.rgb_to_hls(r, g, b)


def to_hex(h, l, s, a):
    r, g, b = colorsys.hls_to_rgb(h, max(0, min(1, l)), max(0, min(1, s)))
    return "#" + "".join(f"{round(v * 255):02x}" for v in (r, g, b)) + a


def dark_of(hexval, role):
    rgb, a, (h, l, s) = parse(hexval)
    if rgb in KEEP:
        return "#" + rgb + a
    # Shadows / dimming overlays (near-black, translucent): keep
    if a and l < 0.2:
        return "#" + rgb + a
    if role == "text":
        if l >= 0.9:                      # white text sits on pink buttons
            return "#" + rgb + a
        if l < 0.35:                      # main dark text -> near white
            return to_hex(h, 0.93, s * 0.4, a)
        nl = 0.5 + (l - 0.35) * 0.55      # muted text -> readable light grey-pink
        if s > 0.5:
            nl = max(nl, 0.68)            # pink/red/green accents stay vivid
        return to_hex(h, nl, s, a)
    if role == "keep":
        return "#" + rgb + a
    # surface: background / border / shadow
    if s > 0.6 and l < 0.8:               # bright accent (buttons, focus borders, warnings)
        return "#" + rgb + a
    if l >= 0.6:                          # light surface -> dark surface, slightly pink
        return to_hex(h, 0.09 + (1 - l) * 0.55, s * 0.45, a)
    return "#" + rgb + a


def role_at(src, pos):
    back = src[max(0, pos - 160):pos]
    m = re.search(r"\.style\.(\w+)\s*=\s*\"?$", back)
    if m:
        key = m.group(1)
    else:
        keys = re.findall(r"([A-Za-z]+)\s*:", back)
        key = keys[-1] if keys else ""
    if key == "accentColor":
        return "keep"
    return "text" if key.lower() == "color" else "surface"


def main():
    src = open(SRC).read()
    lv_start = src.index("const LEVELS")
    lv_end = src.index("};", lv_start)

    pairs, out, last = {}, [], 0
    for m in HEX.finditer(src):
        if lv_start <= m.start() <= lv_end:
            continue                      # moisture level colours: same in both themes
        light = "#" + m.group(1).lower()
        dark = dark_of(m.group(1), role_at(src, m.start()))
        key = (light, dark)
        if key not in pairs:
            pairs[key] = f"--p{len(pairs)}"
        out.append(src[last:m.start()])
        out.append(f"var({pairs[key]})")
        last = m.end()
    out.append(src[last:])
    themed = "".join(out)

    tmp = tempfile.mkdtemp()
    with open(os.path.join(tmp, "build_app.tsx"), "w") as f:
        f.write("declare var React: any, ReactDOM: any;\n" + themed)
    r = subprocess.run(["tsc", "--jsx", "react", "--target", "es2018", "--skipLibCheck",
                        "build_app.tsx"], capture_output=True, text=True, cwd=tmp)
    syntax = [l for l in r.stdout.splitlines() if re.search(r"error TS1\d{3}\b", l)]
    if syntax:
        sys.exit("Syntax errors:\n" + "\n".join(syntax))
    os.replace(os.path.join(tmp, "build_app.js"), os.path.join(ROOT, "app.js"))

    light_vars = "".join(f"{v}:{l};" for (l, d), v in pairs.items())
    dark_vars = "".join(f"{v}:{d};" for (l, d), v in pairs.items())
    version = re.search(r'"version":\s*"([^"]+)"', open(os.path.join(ROOT, "config.json")).read()).group(1)
    page = open(os.path.join(HERE, "index.template.html")).read()
    page = page.replace("/*LIGHT_VARS*/", light_vars).replace("/*DARK_VARS*/", dark_vars)
    page = page.replace("__VERSION__", version)
    open(os.path.join(ROOT, "index.html"), "w").write(page)
    print(f"built v{version}: {len(pairs)} colour variables, app.js {len(open(os.path.join(ROOT, 'app.js')).read())} bytes")


if __name__ == "__main__":
    main()
