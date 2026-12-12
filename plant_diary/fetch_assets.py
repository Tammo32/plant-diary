#!/usr/bin/env python3
"""Runs once while Home Assistant builds the Plant Diary app.

Downloads React and the fonts into ./static so the page never needs the
internet at runtime. React is required (the build fails if it can't be
fetched). Fonts are optional: if they can't be fetched, the page falls
back to the device's own fonts.
"""
import os
import re
import sys
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
REACT = [
    ("react.production.min.js",
     "https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js"),
    ("react-dom.production.min.js",
     "https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js"),
]
FONTS_CSS = ("https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700"
             "&family=DM+Sans:wght@400;500;600;700&display=swap")

STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def main():
    os.makedirs(os.path.join(STATIC, "fonts"), exist_ok=True)

    for name, url in REACT:
        data = get(url)
        if len(data) < 2000 or b"React" not in data:
            sys.exit(f"[fetch_assets] {name} looks wrong ({len(data)} bytes)")
        with open(os.path.join(STATIC, name), "wb") as f:
            f.write(data)
        print(f"[fetch_assets] {name}: {len(data)} bytes")

    try:
        css = get(FONTS_CSS).decode()
        urls = list(dict.fromkeys(re.findall(r"url\((https://fonts\.gstatic\.com/[^)]+)\)", css)))
        if not urls:
            raise ValueError("no font files listed")
        for i, u in enumerate(urls):
            fname = f"f{i}{os.path.splitext(u)[1] or '.woff2'}"
            with open(os.path.join(STATIC, "fonts", fname), "wb") as f:
                f.write(get(u))
            css = css.replace(u, "fonts/" + fname)
        print(f"[fetch_assets] fonts: {len(urls)} files")
    except Exception as e:
        print(f"[fetch_assets] fonts unavailable ({e}) - using fallback fonts")
        css = "/* fonts unavailable at build time - using the device's own fonts */\n"
    with open(os.path.join(STATIC, "fonts.css"), "w") as f:
        f.write(css)


if __name__ == "__main__":
    main()
