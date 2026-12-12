const { useState, useEffect, useRef, useCallback } = React;

const MAX_IMG_PX = 1500;
const MAX_IMG_KB = 900;

// ── UUID (WebView-safe) ───────────────────────────────────────────────
function makeUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// ── Image compression ─────────────────────────────────────────────────
function compressImage(dataUrl, maxPx, maxKb) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      let { width: w, height: h } = img;
      if (w > maxPx || h > maxPx) { const s = maxPx / Math.max(w, h); w = Math.round(w*s); h = Math.round(h*s); }
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      canvas.getContext("2d").drawImage(img, 0, 0, w, h);
      let q = 0.85, result = canvas.toDataURL("image/jpeg", q);
      while (result.length * 0.75 > maxKb * 1024 && q > 0.3) { q -= 0.1; result = canvas.toDataURL("image/jpeg", q); }
      resolve(result);
    };
    img.src = dataUrl;
  });
}

// ── Plant Diary app API (served through HA ingress, so HA's login covers it) ──
// All paths are relative to the page, which HA serves at /api/hassio_ingress/<token>/
const BASE = location.pathname.endsWith("/") ? location.pathname : location.pathname.replace(/[^/]*$/, "");

async function apiGet(path) {
  const r = await fetch(BASE + path, { cache: "no-store" });
  if (!r.ok) throw new Error("API " + r.status);
  return r.json();
}

async function apiPost(path, body) {
  const r = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let d = null; try { d = await r.json(); } catch {}
  if (!r.ok) throw new Error((d && d.error) || ("API " + r.status));
  return d;
}

// Stored photos come back as app URLs; new ones are data: URLs until saved
function photoSrc(photo) { return photo && !photo.startsWith("data:") ? BASE + photo : photo; }

// ── Appearance (per device): auto follows the phone/browser setting ────
const THEME_KEY = "plantdiary_theme";
function loadTheme() { try { return localStorage.getItem(THEME_KEY) || "auto"; } catch { return "auto"; } }
function applyTheme(mode) {
  const dark = mode === "dark" || (mode === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}
function saveTheme(mode) { try { localStorage.setItem(THEME_KEY, mode); } catch {} applyTheme(mode); }

// ── "Watered 3 days ago" ───────────────────────────────────────────────
function wateredText(iso) {
  const d = new Date(iso); if (isNaN(d)) return "";
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((day(new Date()) - day(d)) / 86400000);
  if (n <= 0) return "Watered today";
  if (n === 1) return "Watered yesterday";
  return "Watered " + n + " days ago";
}

// ── HA sensor helpers (the app reads HA for us) ─────────────────────────
async function fetchSensors() { return apiGet("api/sensors"); }
async function fetchMoisture(entityId) {
  const d = await apiGet("api/state/" + encodeURIComponent(entityId));
  const n = parseFloat(d.state);
  if (isNaN(n)) throw new Error("Not a number");
  return n;
}

// ── AI identification (the app holds the API key) ──────────────────────
async function identifyPlant(dataUrl) {
  const compressed = await compressImage(dataUrl, MAX_IMG_PX, MAX_IMG_KB);
  return apiPost("api/identify", { image: compressed });
}

// ── Moisture levels ───────────────────────────────────────────────────
const LEVELS = {
  dry: { label: "Thirsty",   color: "#E8A89C", icon: "💧", max: 30  },
  ok:  { label: "Happy",     color: "#81B59A", icon: "✿",  max: 65  },
  wet: { label: "Saturated", color: "#7BAFD4", icon: "〰", max: 100 },
};
function getLevel(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v); if (n <= 30) return "dry"; if (n <= 65) return "ok"; return "wet";
}

// ── Tags ──────────────────────────────────────────────────────────────
const TAGS = {
  location: { label: "Where",       opts: [["indoor","🏠 Indoor"],["outdoor","🌳 Outdoor"]] },
  light:    { label: "Light",       opts: [["low","🌥 Low light"],["medium","⛅ Medium light"],["bright","🌤 Bright indirect"],["full","☀ Full sun"]] },
  pets:     { label: "Pet safety",  opts: [["safe","🐾 Pet-safe"],["toxic","⚠ Toxic to pets"]] },
};
function tagLabel(group, value) { const o = TAGS[group].opts.find(([k]) => k === value); return o ? o[1] : null; }

// Moisture for a plant: live sensor reading, else the manual fallback
function plantMoisture(p, readings) {
  if (p.haEntityId && readings[p.haEntityId] != null) return readings[p.haEntityId];
  return (p.manualMoisture !== "" && p.manualMoisture != null) ? Number(p.manualMoisture) : null;
}
function wateredTime(p) { const t = p.lastWatered ? new Date(p.lastWatered).getTime() : 0; return isNaN(t) ? 0 : t; }

// Per-device view preferences
function prefLoad(k, fb) { try { return localStorage.getItem(k) || fb; } catch { return fb; } }
function prefSave(k, v)  { try { localStorage.setItem(k, v); } catch {} }

// ── MoistureBar ───────────────────────────────────────────────────────
function MoistureBar({ value, loading }) {
  if (loading) return <div style={{fontSize:11,color:"#C0ADB5",fontStyle:"italic",marginTop:8}}>Fetching from HA…</div>;
  if (value === null || value === undefined || value === "") return <div style={{fontSize:11,color:"#C0ADB5",fontStyle:"italic",marginTop:8}}>No sensor linked yet</div>;
  const m = LEVELS[getLevel(value)]; const pct = Math.min(100, Math.max(0, Number(value)));
  return (
    <div style={{marginTop:10}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
        <span style={{fontSize:11,fontWeight:700,color:m.color,letterSpacing:"0.06em",textTransform:"uppercase"}}>{m.icon} {m.label}</span>
        <span style={{fontSize:11,color:"#B0A0A8"}}>{Math.round(pct)}%</span>
      </div>
      <div style={{background:"#F3ECF0",borderRadius:99,height:5,overflow:"hidden"}}>
        <div style={{width:pct+"%",height:"100%",borderRadius:99,background:`linear-gradient(90deg,${m.color}88,${m.color})`,transition:"width 0.6s ease"}}/>
      </div>
    </div>
  );
}

// ── PlantCard ─────────────────────────────────────────────────────────
function PlantCard({ plant, moisture, loading, onEdit, onDelete, onWatered }) {
  const chips = ["location","light","pets"].map(g => tagLabel(g, plant[g])).filter(Boolean);

  const needsWater = getLevel(moisture) === "dry";
  return (
    <div className="plant-card" style={{background:"#fff",borderRadius:20,overflow:"hidden",
      boxShadow:needsWater?"0 4px 24px #E8A89C44,0 1px 4px #0000000a":"0 2px 16px #D4A0B522,0 1px 4px #0000000a",
      border:needsWater?"1.5px solid #E8A89C55":"1.5px solid #F3ECF0"}}>
      <div style={{aspectRatio:"3 / 2",background:plant.photo?"transparent":"linear-gradient(135deg,#FCE4EC,#FFF0F5)",position:"relative",overflow:"hidden"}}>
        {plant.photo ? <img src={photoSrc(plant.photo)} alt={plant.name} style={{width:"100%",height:"100%",objectFit:"cover"}}/> : <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100%",fontSize:48}}>🪴</div>}
        {needsWater && <div style={{position:"absolute",top:10,right:10,background:"#E8A89C",color:"#fff",borderRadius:99,padding:"3px 10px",fontSize:11,fontWeight:700}}>NEEDS WATER</div>}
      </div>
      <div style={{padding:"14px 16px 16px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}>
          <div style={{flex:1,minWidth:0}}>
            <h3 style={{margin:0,fontSize:16,fontWeight:700,color:"#2D1F27",fontFamily:"'Playfair Display',serif",lineHeight:1.2,overflowWrap:"anywhere"}}>{plant.name}</h3>
            {plant.species && <p style={{margin:"2px 0 0",fontSize:11,color:"#B0A0A8",fontStyle:"italic"}}>{plant.species}</p>}
            {chips.length>0 && <div style={{display:"flex",flexWrap:"wrap",gap:4,marginTop:6}}>
              {chips.map(c => <span key={c} style={{fontSize:10,fontWeight:600,color:c.startsWith("⚠")?"#C06060":"#9A7080",background:c.startsWith("⚠")?"#FEF0F0":"#FFF5F8",border:"1px solid "+(c.startsWith("⚠")?"#F3C8C8":"#F3C8D8"),borderRadius:99,padding:"2px 8px"}}>{c}</span>)}
            </div>}
          </div>
          <div style={{display:"flex",gap:4,marginLeft:8}}>
            <button onClick={()=>onEdit(plant)} style={{background:"none",border:"none",cursor:"pointer",color:"#C8A0B4",fontSize:14,padding:"2px 4px"}}>✎</button>
            <button onClick={()=>onDelete(plant.id)} style={{background:"none",border:"none",cursor:"pointer",color:"#DCC0CC",fontSize:13,padding:"2px 4px"}}>✕</button>
          </div>
        </div>
        {plant.notes && <p style={{margin:"8px 0 0",fontSize:12,color:"#9A8A90",lineHeight:1.5,whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{plant.notes}</p>}
        <MoistureBar value={moisture} loading={loading}/>
        {plant.haEntityId && <div style={{marginTop:5,fontSize:10,color:"#C8B8C0",fontFamily:"monospace",overflowWrap:"anywhere"}}>📡 {plant.haEntityId}</div>}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:12}}>
          <button onClick={()=>onWatered(plant.id)} style={{background:"#FDF0F5",border:"none",borderRadius:99,padding:"5px 12px",fontSize:11,color:"#D4789A",fontWeight:600,cursor:"pointer"}}
            onMouseEnter={e=>e.currentTarget.style.background="#F9D8E8"} onMouseLeave={e=>e.currentTarget.style.background="#FDF0F5"}>💧 Mark Watered</button>
          {plant.lastWatered && <span title={new Date(plant.lastWatered).toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"})} style={{fontSize:10,color:"#C8B0BC"}}>{wateredText(plant.lastWatered)}</span>}
        </div>
      </div>
    </div>
  );
}

// ── SensorPicker ──────────────────────────────────────────────────────
function SensorPicker({ value, onChange }) {
  const [sensors,  setSensors]  = useState([]);
  const [loading,  setLoading]  = useState(false);
  const [error,    setError]    = useState(null);
  const [fetched,  setFetched]  = useState(false);
  function load() {
    setLoading(true); setError(null);
    fetchSensors().then(states => {
      const kw = ["moisture","humidity","soil","water"];
      const filtered = states.filter(s => s.entity_id.startsWith("sensor.") && kw.some(k => s.entity_id.toLowerCase().includes(k)||(s.attributes.friendly_name||"").toLowerCase().includes(k))).sort((a,b)=>a.entity_id.localeCompare(b.entity_id));
      setSensors(filtered.length > 0 ? filtered : states.filter(s=>s.entity_id.startsWith("sensor.")).slice(0,50));
      setFetched(true); setLoading(false);
    }).catch(() => { setError("Couldn't load sensors."); setLoading(false); });
  }
  const IS = {width:"100%",border:"1.5px solid #F0C0D0",borderRadius:8,padding:"8px 10px",fontSize:13,color:"#2D1F27",outline:"none",background:"#fff",fontFamily:"monospace"};
  return (
    <div>
      {!fetched ? (
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          <input value={value} onChange={e=>onChange(e.target.value.trim())} placeholder="sensor.my_plant_soil_moisture"
            style={{...IS,flex:1}} onFocus={e=>e.target.style.borderColor="#F06292"} onBlur={e=>e.target.style.borderColor="#F0C0D0"}/>
          <button onClick={load} disabled={loading}
            style={{background:"linear-gradient(135deg,#FCE4EC,#FFF0F6)",border:"1.5px solid #F3C0D8",borderRadius:8,padding:"8px 12px",fontSize:12,fontWeight:600,color:"#C2185B",cursor:loading?"wait":"pointer",whiteSpace:"nowrap"}}>
            {loading?"…":"Browse ▾"}
          </button>
        </div>
      ) : (
        <div>
          <select value={value} onChange={e=>onChange(e.target.value)} style={{...IS,fontFamily:"inherit",fontSize:13}}>
            <option value="">— No sensor —</option>
            {sensors.map(s=><option key={s.entity_id} value={s.entity_id}>{s.attributes.friendly_name||s.entity_id} ({isNaN(parseFloat(s.state))?s.state:Math.round(parseFloat(s.state))+"%"})</option>)}
          </select>
          <button onClick={()=>setFetched(false)} style={{background:"none",border:"none",fontSize:11,color:"#C0A0B8",cursor:"pointer",marginTop:4,padding:0}}>← Type manually</button>
        </div>
      )}
      {error && <div style={{marginTop:6,fontSize:11,color:"#C06060"}}>{error}</div>}
    </div>
  );
}

// ── Status modal (nothing to configure per device any more) ─────────
function StatusModal({ status, apiOk, theme, onTheme, onClose }) {
  const Row = ({ ok, label, okText, badText }) => (
    <div style={{display:"flex",gap:10,alignItems:"flex-start",padding:"10px 14px",borderRadius:12,marginBottom:10,background:ok?"#EEF6F1":"#FEF0F0"}}>
      <span style={{fontSize:14}}>{ok?"✓":"⚠"}</span>
      <div style={{fontSize:12,lineHeight:1.6,color:ok?"#3A7A5A":"#C06060"}}><strong>{label}</strong><br/>{ok?okText:badText}</div>
    </div>
  );
  return (
    <div style={{position:"fixed",inset:0,background:"#2D1F2788",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16,backdropFilter:"blur(4px)"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:"#fff",borderRadius:24,width:"100%",maxWidth:440,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 24px 64px #2D1F2730"}}>
        <div style={{background:"linear-gradient(135deg,#FCE4EC,#FFF5F8)",padding:"20px 24px 16px",borderBottom:"1px solid #F3ECF0",display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0}}>
          <h2 style={{fontFamily:"'Playfair Display',serif",fontSize:18,color:"#2D1F27"}}>Settings</h2>
          <button onClick={onClose} style={{background:"#fff8",border:"none",borderRadius:99,width:30,height:30,cursor:"pointer",color:"#9A7A88",fontSize:15}}>✕</button>
        </div>
        <div style={{padding:"20px 24px 24px"}}>
          <div style={{fontSize:11,fontWeight:700,color:"#9A8090",letterSpacing:"0.07em",textTransform:"uppercase",marginBottom:8}}>Appearance</div>
          <div style={{display:"flex",background:"#F3ECF0",borderRadius:12,padding:4,gap:4,marginBottom:6}}>
            {[["auto","◐ Auto"],["light","☀ Light"],["dark","☾ Dark"]].map(([k,l])=>(
              <button key={k} onClick={()=>onTheme(k)} style={{flex:1,border:"none",borderRadius:9,padding:"8px 0",fontSize:13,fontWeight:600,cursor:"pointer",
                background:theme===k?"#fff":"transparent",color:theme===k?"#C2185B":"#9A8090",boxShadow:theme===k?"0 1px 4px #0000000a":"none"}}>{l}</button>
            ))}
          </div>
          <div style={{fontSize:11,color:"#B0A0A8",marginBottom:20}}>Auto follows this device's light/dark setting. Saved on this device only.</div>
          <div style={{fontSize:11,fontWeight:700,color:"#9A8090",letterSpacing:"0.07em",textTransform:"uppercase",marginBottom:8}}>Status</div>
          <Row ok={apiOk} label="Plant storage" okText="Plants and photos are saved in Home Assistant and shared across every device." badText="Couldn't load plants. Check the Plant Diary app is running in HA → Settings → Apps."/>
          <Row ok={status.ha} label="Moisture sensors" okText="Read straight from Home Assistant - nothing to set up on this device." badText="The app can't reach Home Assistant. Restart the Plant Diary app."/>
          <Row ok={status.ai} label="AI plant identification" okText="Ready. The API key is kept in Home Assistant, not on this device." badText="No API key yet. Add it in HA → Settings → Apps → Plant Diary → Configuration."/>
          <div style={{textAlign:"center",fontSize:11,color:"#B0A0A8",marginTop:14}}>Plant Diary {status.version ? "v" + status.version : ""}{status.model ? " · AI model " + status.model : ""}</div>
        </div>
      </div>
    </div>
  );
}

// ── Crop modal (drag to move, pinch / slider / wheel to zoom) ──────────
// Crops to the same 3:2 shape the plant cards use, so what you frame is what you see.
const CROP_RATIO = 3 / 2;
const CROP_OUT_W = 1500, CROP_OUT_H = 1000;

function CropModal({ src, onDone, onCancel }) {
  const frameRef = useRef();
  const pointers = useRef(new Map());
  const pinch    = useRef(null);
  const [img,    setImg]    = useState(null);
  const [err,    setErr]    = useState(null);
  const [frameW, setFrameW] = useState(0);
  const [zoom,   setZoom]   = useState(1);
  const [off,    setOff]    = useState({ x: 0, y: 0 });   // image centre offset from frame centre, in screen px
  const [busy,   setBusy]   = useState(false);

  useEffect(() => {
    const i = new Image();
    i.onload  = () => setImg(i);
    i.onerror = () => setErr("Couldn't load that photo.");
    i.src = src;
  }, [src]);

  useEffect(() => {
    const measure = () => frameRef.current && setFrameW(frameRef.current.clientWidth);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [img]);

  const frameH = frameW / CROP_RATIO;
  const base   = (img && frameW) ? Math.max(frameW / img.naturalWidth, frameH / img.naturalHeight) : 1; // "cover" fit
  const scale  = base * zoom;

  function clampOff(o, z) {
    if (!img || !frameW) return o;
    const s = base * z;
    const mx = Math.max(0, (img.naturalWidth  * s - frameW) / 2);
    const my = Math.max(0, (img.naturalHeight * s - frameH) / 2);
    return { x: Math.min(mx, Math.max(-mx, o.x)), y: Math.min(my, Math.max(-my, o.y)) };
  }
  function setZoomClamped(z) {
    const nz = Math.min(4, Math.max(1, z));
    setZoom(nz);
    setOff(o => clampOff(o, nz));
  }
  function dist() {
    const [a, b] = [...pointers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function onDown(e) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) pinch.current = { d: dist(), z: zoom };
  }
  function onMove(e) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      setOff(o => clampOff({ x: o.x + dx, y: o.y + dy }, zoom));
    } else if (pointers.current.size === 2 && pinch.current && pinch.current.d > 0) {
      setZoomClamped(pinch.current.z * dist() / pinch.current.d);
    }
  }
  function onUp(e) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  }
  function onWheel(e) { setZoomClamped(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); }

  async function useCrop() {
    if (!img || !frameW) return;
    setBusy(true);
    try {
      const sw = frameW / scale, sh = frameH / scale;
      const sx = img.naturalWidth  / 2 + (-frameW / 2 - off.x) / scale;
      const sy = img.naturalHeight / 2 + (-frameH / 2 - off.y) / scale;
      const c = document.createElement("canvas");
      c.width = CROP_OUT_W; c.height = CROP_OUT_H;
      c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, CROP_OUT_W, CROP_OUT_H);
      onDone(await compressImage(c.toDataURL("image/jpeg", 0.88), MAX_IMG_PX, MAX_IMG_KB));
    } catch (e) {
      setErr("Couldn't crop that photo.");
      setBusy(false);
    }
  }

  return (
    <div style={{position:"fixed",inset:0,background:"#2D1F27CC",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1100,padding:16,backdropFilter:"blur(4px)"}}>
      <div style={{background:"#fff",borderRadius:24,width:"100%",maxWidth:520,boxShadow:"0 24px 64px #2D1F2730",overflow:"hidden"}}>
        <div style={{background:"linear-gradient(135deg,#FCE4EC,#FFF5F8)",padding:"16px 20px",borderBottom:"1px solid #F3ECF0"}}>
          <h2 style={{fontFamily:"'Playfair Display',serif",fontSize:18,color:"#2D1F27"}}>Frame your photo</h2>
          <p style={{fontSize:12,color:"#9A8090",marginTop:2}}>Drag to move · pinch, scroll or use the slider to zoom</p>
        </div>
        <div style={{padding:"16px 20px 20px"}}>
          {err ? <div style={{background:"#FEF0F0",borderRadius:10,padding:"10px 12px",fontSize:12,color:"#C06060",marginBottom:14}}>{err}</div>
          : <div ref={frameRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onWheel={onWheel}
              style={{position:"relative",width:"100%",aspectRatio:"3 / 2",overflow:"hidden",borderRadius:14,background:"#140E11",touchAction:"none",cursor:"grab",userSelect:"none"}}>
              {img && frameW > 0 && <img src={src} alt="" draggable={false}
                style={{position:"absolute",left:"50%",top:"50%",width:img.naturalWidth*scale,height:img.naturalHeight*scale,maxWidth:"none",
                  transform:`translate(calc(-50% + ${off.x}px), calc(-50% + ${off.y}px))`,pointerEvents:"none"}}/>}
              {!img && <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",color:"#E8C0D0",fontSize:13}}>Loading photo…</div>}
            </div>}
          {!err && <div style={{display:"flex",alignItems:"center",gap:10,margin:"14px 0 4px"}}>
            <span style={{fontSize:14,color:"#C8A0B4"}}>－</span>
            <input type="range" min="1" max="4" step="0.01" value={zoom} onChange={e=>setZoomClamped(parseFloat(e.target.value))} style={{flex:1,accentColor:"#E91E63"}}/>
            <span style={{fontSize:14,color:"#C8A0B4"}}>＋</span>
          </div>}
          <div style={{display:"flex",gap:10,marginTop:14}}>
            <button onClick={onCancel} style={{flex:1,border:"1.5px solid #F0C0D0",borderRadius:12,padding:"11px 0",fontSize:14,fontWeight:600,color:"#9A7080",background:"#fff",cursor:"pointer"}}>Cancel</button>
            {!err && <button onClick={useCrop} disabled={!img||busy} style={{flex:2,border:"none",borderRadius:12,padding:"11px 0",fontSize:14,fontWeight:700,color:"#fff",background:"linear-gradient(135deg,#F06292,#E91E63)",cursor:(img&&!busy)?"pointer":"wait",boxShadow:"0 4px 16px #E91E6344"}}>{busy?"Saving…":"Use photo"}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Plant modal ───────────────────────────────────────────────────────
function PlantModal({ plant, status, onSave, onClose }) {
  const blank = {id:null,name:"",species:"",notes:"",photo:null,haEntityId:"",manualMoisture:"",lastWatered:null,addedAt:null,location:"",light:"",pets:""};
  const [form,       setForm]      = useState(Object.assign({}, blank, plant));
  const [identifying, setID]       = useState(false);
  const [compressing, setComp]     = useState(false);
  const [idResult,   setIdResult]  = useState(null);
  const [idError,    setIdError]   = useState(null);
  const [cropSrc,    setCropSrc]   = useState(null);
  const fileRef = useRef();
  const isEdit  = !!form.id;

  function handlePhoto(e) {
    const file = e.target.files[0]; e.target.value = ""; if (!file) return;
    const r = new FileReader();
    // Scale big phone photos down a bit first so the crop window stays smooth,
    // then let you frame it. The crop output is shrunk again for saving.
    r.onload = ev => {
      setComp(true);
      compressImage(ev.target.result, 2400, 4000)
        .then(setCropSrc)
        .finally(() => setComp(false));
    };
    r.readAsDataURL(file);
  }
  function handleCropped(dataUrl) {
    setForm(f=>({...f,photo:dataUrl})); setIdResult(null); setCropSrc(null);
  }

  async function handleID() {
    if (!form.photo) return;
    if (!status.ai) { setIdError("No API key yet - add it in HA → Settings → Apps → Plant Diary → Configuration."); return; }
    if (isEdit && (form.notes.trim() || form.species.trim()) &&
        !window.confirm("Re-identify this plant?\n\nThis will replace its species, notes, light and pet-safety tags with the new AI result. The name and Indoor/Outdoor stay the same, and nothing is saved until you press Save Changes.")) return;
    setID(true); setComp(true); setIdError(null);
    try {
      // A stored photo is a URL - fetch it so it can be sent for identification
      let src = form.photo;
      if (!src.startsWith("data:")) {
        const blob = await (await fetch(photoSrc(src))).blob();
        src = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
      }
      const result = await identifyPlant(src);
      setComp(false);
      setIdResult(result);
      // New plant: fill the blanks. Existing plant: refresh species + care notes
      // (keeps the name you gave it; nothing is saved until you press Save Changes).
      const pick = (group, v) => TAGS[group].opts.some(([k]) => k === v) ? v : null;
      setForm(f=>({...f,
        name:     f.name || result.commonName,
        species:  result.scientificName || f.species,
        notes:    f.id ? (result.care || f.notes) : (f.notes || result.care || ""),
        light:    pick("light", result.light) || f.light,
        pets:     pick("pets", result.petSafety) || f.pets,
        location: f.location || pick("location", result.setting) || ""
      }));
    } catch(e) { setIdError("Identification failed: "+e.message); }
    finally { setID(false); setComp(false); }
  }

  function handleSave() {
    if (!form.name.trim()) return;
    onSave({...form, id:form.id||makeUUID(), addedAt:form.addedAt||new Date().toISOString()});
  }

  const IS={width:"100%",border:"1.5px solid #F0E0E8",borderRadius:10,padding:"9px 12px",fontSize:14,color:"#2D1F27",outline:"none"};
  const LS={display:"block",fontSize:11,fontWeight:700,color:"#9A8090",letterSpacing:"0.07em",textTransform:"uppercase",marginBottom:4};

  return (
    <div style={{position:"fixed",inset:0,background:"#2D1F2788",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,padding:16,backdropFilter:"blur(4px)"}} onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{background:"#fff",borderRadius:24,width:"100%",maxWidth:440,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 24px 64px #2D1F2730"}}>
        <div style={{background:"linear-gradient(135deg,#FCE4EC,#FFF5F8)",padding:"20px 24px 16px",borderBottom:"1px solid #F3ECF0",display:"flex",justifyContent:"space-between",alignItems:"center",position:"sticky",top:0,zIndex:1}}>
          <h2 style={{fontFamily:"'Playfair Display',serif",fontSize:20,color:"#2D1F27"}}>{isEdit?"Edit Plant":"Add a Plant"}</h2>
          <button onClick={onClose} style={{background:"#fff8",border:"none",borderRadius:99,width:32,height:32,cursor:"pointer",color:"#9A7A88",fontSize:16}}>✕</button>
        </div>
        <div style={{padding:"20px 24px 24px"}}>
          <div onClick={()=>fileRef.current.click()} style={{borderRadius:16,overflow:"hidden",cursor:"pointer",aspectRatio:"3 / 2",background:form.photo?"transparent":"linear-gradient(135deg,#FCE4EC,#FFF5F8)",border:form.photo?"none":"2px dashed #E8C0D0",display:"flex",alignItems:"center",justifyContent:"center",position:"relative",marginBottom:4}}>
            {form.photo ? <><img src={photoSrc(form.photo)} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/><div style={{position:"absolute",inset:0,background:"#0005",display:"flex",alignItems:"center",justifyContent:"center",opacity:0,transition:"opacity 0.2s",color:"#fff",fontSize:13,fontWeight:600}} onMouseEnter={e=>e.currentTarget.style.opacity=1} onMouseLeave={e=>e.currentTarget.style.opacity=0}>Change Photo</div></>
            : <div style={{textAlign:"center",color:"#C8A0B4"}}><div style={{fontSize:32,marginBottom:6}}>📷</div><div style={{fontSize:13,fontWeight:500}}>Upload a photo</div><div style={{fontSize:11,color:"#D0B0C0",marginTop:2}}>You can frame it next</div></div>}
            <input ref={fileRef} type="file" accept="image/*" style={{display:"none"}} onChange={handlePhoto}/>
          </div>
          {form.photo && <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",margin:"2px 2px 6px"}}>
            <span style={{fontSize:11,color:"#C0A8B8"}}>Tap photo to change it</span>
            <button onClick={()=>setCropSrc(photoSrc(form.photo))} style={{background:"none",border:"none",color:"#C2185B",fontSize:12,fontWeight:700,cursor:"pointer",padding:"2px 0"}}>✂ Adjust photo</button>
          </div>}
          {form.photo && <button onClick={handleID} disabled={identifying} style={{width:"100%",margin:"8px 0 14px",background:identifying?"#F3ECF0":"linear-gradient(135deg,#FCE4EC,#FFF0F6)",border:"1.5px solid #F3C0D8",borderRadius:12,padding:"10px 0",color:identifying?"#C0A0B0":"#C2185B",fontSize:13,fontWeight:700,cursor:identifying?"not-allowed":"pointer",letterSpacing:"0.04em"}}>
            {compressing?"⟳ Compressing image…":identifying?"✦ Identifying…":"✦ Identify with AI"}
          </button>}
          {idResult&&<div style={{background:"#FFF5F8",border:"1px solid #F3C8D8",borderRadius:12,padding:"10px 14px",marginBottom:14,fontSize:12,color:"#7A4A5A"}}><strong style={{color:"#C2185B"}}>{idResult.commonName}</strong>{idResult.scientificName&&<em style={{marginLeft:6,color:"#B08090"}}>{idResult.scientificName}</em>}{idResult.care&&<div style={{marginTop:4,color:"#9A7080"}}>{idResult.care}</div>}<div style={{marginTop:4,color:"#B0A0A8"}}>Confidence: {idResult.confidence} · Prefers {idResult.moisturePreference} moisture</div>{isEdit&&<div style={{marginTop:6,color:"#C2185B",fontWeight:600}}>Species and notes updated below. Check them, then Save Changes.</div>}</div>}
          {idError&&<div style={{background:"#FEF0F0",borderRadius:10,padding:"8px 12px",marginBottom:14,fontSize:12,color:"#C06060"}}>{idError}</div>}

          <div style={{marginBottom:12}}><label style={LS}>Plant Name *</label><input value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} placeholder="e.g. Kitchen Fern" style={IS} onFocus={e=>e.target.style.borderColor="#F06292"} onBlur={e=>e.target.style.borderColor="#F0E0E8"}/></div>
          <div style={{marginBottom:12}}><label style={LS}>Species</label><input value={form.species} onChange={e=>setForm(f=>({...f,species:e.target.value}))} placeholder="e.g. Nephrolepis exaltata" style={IS} onFocus={e=>e.target.style.borderColor="#F06292"} onBlur={e=>e.target.style.borderColor="#F0E0E8"}/></div>
          <div style={{marginBottom:14}}>
            <label style={LS}>Tags <span style={{fontWeight:400,textTransform:"none",letterSpacing:0,color:"#C8B0BC"}}>(AI fills light & pet safety)</span></label>
            {Object.entries(TAGS).map(([g, def]) => (
              <div key={g} style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:6,marginBottom:6}}>
                <span style={{fontSize:11,color:"#B0A0A8",width:70}}>{def.label}</span>
                {def.opts.map(([k, l]) => { const on = form[g] === k; return (
                  <button key={k} type="button" onClick={()=>setForm(f=>({...f,[g]: on ? "" : k}))}
                    style={{border:"1.5px solid "+(on?"#F06292":"#EDD8E4"),background:on?"linear-gradient(135deg,#FCE4EC,#FFF0F5)":"#fff",color:on?"#C2185B":"#9A8090",borderRadius:99,padding:"4px 10px",fontSize:12,fontWeight:600,cursor:"pointer"}}>{l}</button>
                ); })}
              </div>
            ))}
          </div>
          <div style={{marginBottom:14}}><label style={LS}>Notes</label><textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} placeholder="Care tips, location, personality…" rows={3} style={{...IS,resize:"vertical"}} onFocus={e=>e.target.style.borderColor="#F06292"} onBlur={e=>e.target.style.borderColor="#F0E0E8"}/></div>

          <div style={{marginBottom:14,padding:"12px 14px",background:"#FFF5F8",borderRadius:12,border:"1px solid #F3C8D8"}}>
            <label style={{...LS,color:"#C2185B",marginBottom:8}}>🏠 Moisture Sensor</label>
            <SensorPicker value={form.haEntityId} onChange={v=>setForm(f=>({...f,haEntityId:v}))}/>
            <div style={{marginTop:8,fontSize:11,color:"#B08090"}}>Leave blank if no sensor yet</div>
          </div>
          <div style={{marginBottom:20}}><label style={LS}>Manual Moisture % <span style={{fontWeight:400,color:"#C8B0BC"}}>(fallback)</span></label><input type="number" min="0" max="100" value={form.manualMoisture} onChange={e=>setForm(f=>({...f,manualMoisture:e.target.value}))} placeholder="0–100" style={IS} onFocus={e=>e.target.style.borderColor="#F06292"} onBlur={e=>e.target.style.borderColor="#F0E0E8"}/></div>

          <button onClick={handleSave} disabled={!form.name.trim()}
            style={{width:"100%",border:"none",borderRadius:12,padding:"13px 0",fontSize:15,fontWeight:700,background:form.name.trim()?"linear-gradient(135deg,#F06292,#E91E63)":"#F0E0E8",color:form.name.trim()?"#fff":"#C8A0B4",cursor:form.name.trim()?"pointer":"not-allowed",boxShadow:form.name.trim()?"0 4px 16px #E91E6344":"none"}}>
            {isEdit?"Save Changes":"Add Plant 🌿"}
          </button>
        </div>
      </div>
      {cropSrc && <CropModal src={cropSrc} onDone={handleCropped} onCancel={()=>setCropSrc(null)}/>}
    </div>
  );
}

// ── App ───────────────────────────────────────────────────────────────
function App() {
  const [plants,  setPlants]  = useState([]);
  const [status,  setStatus]  = useState({ai:false,ha:false});
  const [theme,   setTheme]   = useState(loadTheme);
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "auto" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = () => applyTheme("auto");
    mq.addEventListener ? mq.addEventListener("change", h) : mq.addListener(h);
    return () => { mq.removeEventListener ? mq.removeEventListener("change", h) : mq.removeListener(h); };
  }, [theme]);
  function changeTheme(k) { setTheme(k); saveTheme(k); }
  const [modal,   setModal]   = useState(null);
  const [showSt,  setShowSt]  = useState(false);
  const [filter,  setFilterS] = useState(() => prefLoad("plantdiary_filter", "all"));
  const [sortBy,  setSortS]   = useState(() => prefLoad("plantdiary_sort", "thirsty"));
  const [readings, setReadings] = useState({});
  function setFilter(v) { setFilterS(v); prefSave("plantdiary_filter", v); }
  function setSort(v)   { setSortS(v);   prefSave("plantdiary_sort", v); }
  const [loading, setLoading] = useState(true);
  const [apiOk,   setApiOk]   = useState(false);
  const [saving,  setSaving]  = useState(false);
  const [syncErr, setSyncErr] = useState(null);

  // Load plants from API on mount
  useEffect(() => {
    apiGet("api/plants")
      .then(data => { setPlants(data); setApiOk(true); setLoading(false); })
      .catch(() => { setApiOk(false); setLoading(false); });
    apiGet("api/status").then(setStatus).catch(() => {});
  }, []);

  // Poll every linked sensor every 30s (one place, so sorting can use the values)
  const sensorKey = [...new Set(plants.map(p => p.haEntityId).filter(Boolean))].sort().join(",");
  useEffect(() => {
    if (!sensorKey) return;
    let active = true;
    const ids = sensorKey.split(",");
    function poll() {
      Promise.all(ids.map(id => fetchMoisture(id).then(v => [id, v]).catch(() => [id, null])))
        .then(pairs => { if (active) setReadings(Object.fromEntries(pairs)); });
    }
    poll(); const t = setInterval(poll, 30000);
    return () => { active = false; clearInterval(t); };
  }, [sensorKey]);

  // Save all plants back to API
  async function persistPlants(updated) {
    setPlants(updated);
    setSaving(true); setSyncErr(null);
    try {
      // Unchanged photos are already stored - only send new ones (data: URLs)
      await apiPost("api/plants", updated.map(p => (p.photo && p.photo.startsWith("data:")) ? p : {...p, photo:null}));
      setPlants(await apiGet("api/plants"));
    } catch(e) {
      setSyncErr("Sync failed — that change wasn't saved. Try again.");
    } finally { setSaving(false); }
  }

  function handleSave(plant) {
    const updated = plants.find(p=>p.id===plant.id) ? plants.map(p=>p.id===plant.id?plant:p) : [...plants,plant];
    persistPlants(updated);
    setModal(null);
  }
  function handleDelete(id) {
    if (window.confirm("Remove this plant?")) persistPlants(plants.filter(p=>p.id!==id));
  }
  function handleWatered(id) {
    persistPlants(plants.map(p=>p.id===id?{...p,lastWatered:new Date().toISOString()}:p));
  }

  const FILTERS = {
    all:      ["All", () => true],
    indoor:   ["🏠 Indoor", p => p.location === "indoor"],
    outdoor:  ["🌳 Outdoor", p => p.location === "outdoor"],
    thirsty:  ["💧 Needs water", p => getLevel(plantMoisture(p, readings)) === "dry"],
    nosensor: ["No sensor", p => !p.haEntityId],
  };
  const SORTS = {
    thirsty: ["Thirstiest first", (a, b) => {
      const ma = plantMoisture(a, readings), mb = plantMoisture(b, readings);
      if (ma == null && mb == null) return wateredTime(a) - wateredTime(b);
      if (ma == null) return 1; if (mb == null) return -1;
      return ma - mb;
    }],
    az:      ["Name A–Z", (a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })],
    watered: ["Longest since watered", (a, b) => wateredTime(a) - wateredTime(b)],
  };
  const activeFilter = FILTERS[filter] ? filter : "all";
  const activeSort   = SORTS[sortBy] ? sortBy : "thirsty";
  const filtered = plants.filter(FILTERS[activeFilter][1]).sort(SORTS[activeSort][1]);
  // In "All", group into Indoor / Outdoor once anything has been tagged
  const groups = (activeFilter === "all" && plants.some(p => p.location))
    ? [["🏠 Indoor", filtered.filter(p => p.location === "indoor")],
       ["🌳 Outdoor", filtered.filter(p => p.location === "outdoor")],
       ["Not tagged yet", filtered.filter(p => !p.location)]].filter(([, list]) => list.length)
    : [[null, filtered]];
  const haActive  = status.ha;
  const aiActive  = status.ai;

  if (loading) return (
    <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",minHeight:"100vh",color:"#C8A0B0",gap:12}}>
      <div style={{fontSize:48}}>🌿</div>
      <div style={{fontFamily:"'Playfair Display',serif",fontSize:18}}>Loading Plant Diary…</div>
    </div>
  );

  return (
    <div style={{minHeight:"100vh"}}>
      {/* Header */}
      <div style={{background:"#fff",borderBottom:"1px solid #F3ECF0",padding:"0 20px",position:"sticky",top:0,zIndex:100,boxShadow:"0 1px 16px #D4A0B515"}}>
        <div style={{maxWidth:960,margin:"0 auto",display:"flex",alignItems:"center",justifyContent:"space-between",height:60}}>
          <div>
            <h1 style={{fontFamily:"'Playfair Display',serif",fontSize:22,fontWeight:700,color:"#2D1F27",letterSpacing:"-0.02em"}}>🌿 Plant Diary</h1>
            <p style={{fontSize:11,color:"#C0A0B0",letterSpacing:"0.05em"}}>
              {plants.length} {plants.length===1?"plant":"plants"}
              {apiOk  && <span style={{color:"#81B59A",marginLeft:6}}>· synced ✓</span>}
              {!apiOk && <span style={{color:"#E8A89C",marginLeft:6}}>· app offline</span>}
              {saving && <span style={{color:"#C8B0BC",marginLeft:6}}>· saving…</span>}
              {haActive && <span style={{color:"#81B59A",marginLeft:6}}>· HA ✓</span>}
              {aiActive && <span style={{color:"#C2185B",marginLeft:6}}>· AI ✓</span>}
            </p>
          </div>
          <div style={{display:"flex",gap:8,alignItems:"center"}}>
            <button onClick={()=>setShowSt(true)} style={{background:"#FFF0F5",border:"1.5px solid #F3C8D8",borderRadius:99,padding:"7px 14px",fontSize:12,fontWeight:600,color:"#C2185B",cursor:"pointer"}}>⚙ Settings</button>
            <button onClick={()=>setModal({})} style={{background:"linear-gradient(135deg,#F06292,#E91E63)",color:"#fff",border:"none",borderRadius:99,padding:"9px 18px",fontSize:13,fontWeight:700,cursor:"pointer",boxShadow:"0 3px 12px #E91E6340",whiteSpace:"nowrap"}}>+ Add Plant</button>
          </div>
        </div>
      </div>

      <div style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 48px"}}>
        {/* Add-on not running warning */}
        {!apiOk && (
          <div style={{background:"#FEF0F0",border:"1px solid #F3C8C8",borderRadius:14,padding:"16px 18px",marginBottom:24,display:"flex",gap:12,alignItems:"flex-start"}}>
            <span style={{fontSize:20}}>⚠️</span>
            <div>
              <div style={{fontSize:13,fontWeight:700,color:"#C06060",marginBottom:4}}>Plant Diary app is not responding</div>
              <div style={{fontSize:12,color:"#9A6060",lineHeight:1.6}}>
                Go to <strong>HA → Settings → Apps → Plant Diary</strong> and make sure it is started. Plants cannot be saved or shared between devices until it is running.
              </div>
            </div>
          </div>
        )}

        {syncErr && <div style={{background:"#FEF0F0",border:"1px solid #F3C8C8",borderRadius:10,padding:"10px 14px",marginBottom:16,fontSize:12,color:"#C06060"}}>{syncErr}</div>}

        {/* Filters */}
        {plants.length>0&&(
          <div style={{display:"flex",gap:8,marginBottom:24,flexWrap:"wrap",alignItems:"center"}}>
            {Object.entries(FILTERS).map(([k,[l]])=>(
              <button key={k} onClick={()=>setFilter(k)} style={{border:"1.5px solid "+(activeFilter===k?"#F06292":"#EDD8E4"),background:activeFilter===k?"linear-gradient(135deg,#FCE4EC,#FFF0F5)":"#fff",color:activeFilter===k?"#C2185B":"#9A8090",borderRadius:99,padding:"6px 14px",fontSize:12,fontWeight:600,cursor:"pointer"}}>{l}</button>
            ))}
            <label style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:6,fontSize:12,color:"#9A8090"}}>
              Sort
              <select value={activeSort} onChange={e=>setSort(e.target.value)} style={{border:"1.5px solid #EDD8E4",borderRadius:99,padding:"6px 10px",fontSize:12,fontWeight:600,color:"#C2185B",background:"#fff",cursor:"pointer"}}>
                {Object.entries(SORTS).map(([k,[l]])=><option key={k} value={k}>{l}</option>)}
              </select>
            </label>
          </div>
        )}

        {/* Grid */}
        {filtered.length>0
          ?groups.map(([title, list]) => (
            <div key={title || "all"} style={{marginBottom:28}}>
              {title && <h2 style={{fontFamily:"'Playfair Display',serif",fontSize:17,color:"#9A7080",margin:"0 0 12px"}}>{title} <span style={{fontFamily:"inherit",fontSize:12,color:"#C8B0BC",fontWeight:400}}>{list.length}</span></h2>}
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(240px,1fr))",gap:20}}>
                {list.map(p=><PlantCard key={p.id} plant={p} moisture={plantMoisture(p, readings)} loading={!!p.haEntityId && !(p.haEntityId in readings)}
                  onEdit={setModal} onDelete={handleDelete} onWatered={handleWatered}/>)}
              </div>
            </div>
          ))
          :<div style={{textAlign:"center",padding:"64px 24px",color:"#C8A8B8"}}>
            <div style={{fontSize:56,marginBottom:16}}>🪴</div>
            <h2 style={{fontFamily:"'Playfair Display',serif",color:"#9A7080",fontSize:22,margin:"0 0 8px"}}>{plants.length===0?"No plants yet":"No plants match this filter"}</h2>
            {plants.length===0&&<><p style={{fontSize:14,margin:"0 0 24px"}}>Add your first plant to get started</p><button onClick={()=>setModal({})} style={{background:"linear-gradient(135deg,#F06292,#E91E63)",color:"#fff",border:"none",borderRadius:99,padding:"11px 24px",fontSize:14,fontWeight:700,cursor:"pointer",boxShadow:"0 4px 16px #E91E6340"}}>Add your first plant 🌿</button></>}
          </div>
        }
      </div>

      {modal!==null&&<PlantModal plant={modal} status={status} onSave={handleSave} onClose={()=>setModal(null)}/>}
      {showSt&&<StatusModal status={status} apiOk={apiOk} theme={theme} onTheme={changeTheme} onClose={()=>setShowSt(false)}/>}
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App/>);
