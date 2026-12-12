#!/usr/bin/env python3
"""Plant Diary - Home Assistant app (add-on).

v2.0.0: the page and its API are served only through HA ingress, so HA's own
login protects everything. No API key in the page, no open LAN port.
 - Plant data and photos stay in /data (same files as v1).
 - AI plant ID runs here, using the key from the app's Configuration tab.
 - Moisture sensor values are read from HA with the Supervisor token.
"""
import base64
import json
import os
import re
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

DATA_DIR = "/data"
PLANTS_FILE = os.path.join(DATA_DIR, "plants.json")
PHOTOS_DIR = os.path.join(DATA_DIR, "photos")
OPTIONS_FILE = os.path.join(DATA_DIR, "options.json")
APP_DIR = os.path.dirname(os.path.abspath(__file__))
INDEX_FILE = os.path.join(APP_DIR, "index.html")
STATIC_DIR = os.path.join(APP_DIR, "static")
STATIC_TYPES = {".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
                ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf"}
STATIC_RE = re.compile(r"^/static/([A-Za-z0-9_-][A-Za-z0-9._-]*(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)?)$")
PORT = 8765

# HA ingress always connects from the Supervisor's ingress gateway.
INGRESS_GATEWAY = "172.30.32.2"
SUPERVISOR_TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
HA_API = "http://supervisor/core/api"
ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
DEFAULT_MODEL = "claude-sonnet-5-5"
MAX_BODY = 40 * 1024 * 1024

ID_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
ENTITY_RE = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
DATA_URL_RE = re.compile(r"^data:(image/[A-Za-z0-9.+-]+);base64,(.+)$", re.S)

try:
    with open(os.path.join(APP_DIR, "config.json")) as _f:
        APP_VERSION = json.load(_f).get("version", "")
except Exception:
    APP_VERSION = ""

ID_PROMPT = (
    "Identify the plant. Respond ONLY with raw JSON, no markdown:\n"
    '{"commonName":"string","scientificName":"string","confidence":"high|medium|low",'
    '"care":"1-2 sentence watering tip","moisturePreference":"low|medium|high",'
    '"light":"low|medium|bright|full","petSafety":"safe|toxic",'
    '"setting":"indoor|outdoor"}\n'
    "light = the light this species prefers (bright = bright indirect, full = full sun). "
    "petSafety = whether the species is toxic to cats or dogs (toxic if either). "
    "setting = whether this photo looks like it was taken indoors or outdoors.\n"
    'If unsure set commonName to "Unknown Plant".'
)

os.makedirs(PHOTOS_DIR, exist_ok=True)
if not os.path.exists(PLANTS_FILE):
    with open(PLANTS_FILE, "w") as f:
        json.dump([], f)


# ── Storage ─────────────────────────────────────────────────────────────
def load_plants():
    try:
        with open(PLANTS_FILE) as f:
            return json.load(f)
    except Exception:
        return []


def save_plants(plants):
    tmp = PLANTS_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(plants, f)
    os.replace(tmp, PLANTS_FILE)


def photo_path(plant_id):
    return os.path.join(PHOTOS_DIR, f"{plant_id}.jpg")


def save_photo(plant_id, data_url):
    m = DATA_URL_RE.match(data_url or "")
    if not m:
        return False
    try:
        with open(photo_path(plant_id), "wb") as f:
            f.write(base64.b64decode(m.group(2)))
        return True
    except Exception as e:
        print(f"[PlantDiary] Photo save error for {plant_id}: {e}")
        return False


def plants_for_client():
    plants = load_plants()
    for p in plants:
        pid = str(p.get("id", ""))
        path = photo_path(pid) if ID_RE.match(pid) else None
        if path and os.path.exists(path):
            p["photo"] = f"api/photo/{pid}.jpg?v={int(os.path.getmtime(path))}"
        else:
            p["photo"] = None
    return plants


def load_options():
    try:
        with open(OPTIONS_FILE) as f:
            return json.load(f)
    except Exception:
        return {}


# ── Home Assistant (via Supervisor) ────────────────────────────────────
def ha_get(path):
    req = urllib.request.Request(
        HA_API + path, headers={"Authorization": "Bearer " + SUPERVISOR_TOKEN}
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


# ── AI plant identification ─────────────────────────────────────────────
def identify(data_url):
    opts = load_options()
    key = (opts.get("anthropic_api_key") or "").strip()
    if not key:
        raise ValueError("No Anthropic API key set - add it in the Plant Diary app's Configuration tab.")
    m = DATA_URL_RE.match(data_url or "")
    if not m:
        raise ValueError("Image processing failed")
    payload = {
        "model": (opts.get("ai_model") or DEFAULT_MODEL).strip(),
        "max_tokens": 1000,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "image", "source": {"type": "base64", "media_type": m.group(1), "data": m.group(2)}},
                {"type": "text", "text": ID_PROMPT},
            ],
        }],
    }
    req = urllib.request.Request(
        ANTHROPIC_URL,
        data=json.dumps(payload).encode(),
        headers={"content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read())["error"]["message"]
        except Exception:
            msg = f"HTTP {e.code}"
        raise RuntimeError(msg)
    text = "".join(b.get("text", "") for b in d.get("content", []) if b.get("type") == "text")
    found = re.search(r"\{.*\}", text, re.S)
    if not found:
        return {"commonName": "Unknown Plant"}
    return json.loads(found.group(0))


# ── HTTP ────────────────────────────────────────────────────────────────
class Handler(BaseHTTPRequestHandler):

    def log_message(self, fmt, *args):
        print("[PlantDiary] " + fmt % args)

    def from_ingress(self):
        if self.client_address[0] == INGRESS_GATEWAY:
            return True
        self.send_json(403, {"error": "Open Plant Diary from Home Assistant"})
        return False

    def send_json(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype, cache):
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_BODY:
            self.send_json(413, {"error": "Payload too large"})
            return None
        try:
            return json.loads(self.rfile.read(length))
        except Exception:
            self.send_json(400, {"error": "Invalid JSON"})
            return None

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/health":
            self.send_json(200, {"status": "ok", "service": "plant-diary"})
            return
        if not self.from_ingress():
            return
        if path in ("", "/", "/index.html"):
            self.send_file(INDEX_FILE, "text/html; charset=utf-8", "no-cache")
            return
        m = STATIC_RE.match(path)
        if m:
            rel = m.group(1)
            full = os.path.join(STATIC_DIR, rel)
            ctype = STATIC_TYPES.get(os.path.splitext(rel)[1])
            if ctype and os.path.isfile(full):
                self.send_file(full, ctype, "public, max-age=604800")
            else:
                self.send_json(404, {"error": "Not found"})
            return
        if path == "/api/status":
            opts = load_options()
            key = (opts.get("anthropic_api_key") or "").strip()
            self.send_json(200, {"ai": bool(key), "ha": bool(SUPERVISOR_TOKEN), "version": APP_VERSION,
                                 "model": (opts.get("ai_model") or DEFAULT_MODEL).strip()})
            return
        if path == "/api/plants":
            self.send_json(200, plants_for_client())
            return
        m = re.match(r"^/api/photo/([A-Za-z0-9-]{1,64})\.jpg$", path)
        if m:
            p = photo_path(m.group(1))
            if os.path.exists(p):
                self.send_file(p, "image/jpeg", "private, max-age=31536000")
            else:
                self.send_json(404, {"error": "No photo"})
            return
        if path == "/api/sensors":
            try:
                states = ha_get("/states")
            except Exception as e:
                self.send_json(502, {"error": f"Couldn't reach Home Assistant: {e}"})
                return
            self.send_json(200, [
                {"entity_id": s["entity_id"], "state": s.get("state"),
                 "attributes": {"friendly_name": (s.get("attributes") or {}).get("friendly_name")}}
                for s in states if s.get("entity_id", "").startswith("sensor.")
            ])
            return
        m = re.match(r"^/api/state/(.+)$", path)
        if m:
            entity_id = unquote(m.group(1))
            if not ENTITY_RE.match(entity_id):
                self.send_json(400, {"error": "Bad entity id"})
                return
            try:
                s = ha_get("/states/" + entity_id)
            except Exception as e:
                self.send_json(502, {"error": f"Couldn't read {entity_id}: {e}"})
                return
            self.send_json(200, {"entity_id": entity_id, "state": s.get("state")})
            return
        self.send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if not self.from_ingress():
            return
        payload = self.read_json()
        if payload is None:
            return
        if path == "/api/plants":
            if not isinstance(payload, list):
                self.send_json(400, {"error": "Expected a list of plants"})
                return
            plants = []
            for p in payload:
                if not isinstance(p, dict) or not ID_RE.match(str(p.get("id", ""))):
                    continue
                photo = p.pop("photo", None)
                if isinstance(photo, str) and photo.startswith("data:"):
                    save_photo(p["id"], photo)
                plants.append(p)
            save_plants(plants)
            keep = {p["id"] for p in plants}
            for fname in os.listdir(PHOTOS_DIR):
                if fname.endswith(".jpg") and fname[:-4] not in keep:
                    os.remove(os.path.join(PHOTOS_DIR, fname))
            self.send_json(200, {"ok": True, "count": len(plants)})
            return
        if path == "/api/identify":
            try:
                result = identify(payload.get("image") if isinstance(payload, dict) else None)
            except Exception as e:
                self.send_json(400, {"error": str(e)})
                return
            self.send_json(200, result)
            return
        self.send_json(404, {"error": "Not found"})


if __name__ == "__main__":
    print(f"[PlantDiary] v{APP_VERSION} starting on port {PORT} (ingress only)")
    print(f"[PlantDiary] Data directory: {DATA_DIR}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
