// organism.js — the nightcrew organism, as a reusable embeddable module.
// data-driven visualization of an autonomous agent crew: every light is a real
// logged event. generic — any agentic system emitting this event schema can be
// observed with it. zero dependencies, plain canvas 2d.
//
// usage:
//   const org = mountOrganism(canvas, events, { duration: 30, loop: true });
//   org.stop();  // when done
//
// events: [{t, type, site?, detail?}] — types: delegate, workpulse, commit,
//   merge, refuse, orphanmerge, memread, memwrite, orphan, kill, restart
function mountOrganism(canvas, events, opts = {}) {

// ============================================================================
// nightcrew organism — a data-driven visualization of an autonomous agent crew
// every light you see is a real event from the shift log. nothing is acted.
// engine is generic: any JSONL event stream of an agentic system can drive it.
// ============================================================================
const cv = canvas;
const ctx = cv.getContext('2d');
const W = 1920, H = 1080, SX = 1.5;

function prand(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
function lerp(a, b, f) { return a + (b - a) * f; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function easeOut(f) { return 1 - Math.pow(1 - clamp(f, 0, 1), 3); }
function easeInOut(f) { f = clamp(f, 0, 1); return f < .5 ? 4*f*f*f : 1 - Math.pow(-2*f+2, 3)/2; }

const C = {
  heart:  '#79c0ff',
  omega:  '#8ea8ff',
  memory: '#d2a8ff',
  worker: '#ffd479',
  chain:  '#56d364',
  gate:   '#3fb0ff',
  refuse: '#ff6e63',
  dim:    '#2a3140'
};

// ---------- logical layout (1280x720 space) ----------
const L = {
  heart:  { x: 330, y: 380 },
  memory: { x: 250, y: 150 },
  agents: [ {x:290,y:320},{x:255,y:400},{x:310,y:450},{x:350,y:310},{x:370,y:430} ],
  sites:  [ {x:820,y:200},{x:870,y:420},{x:790,y:560} ],
  gate:   { x: 962, y0: 120, y1: 620 },
  chain0: { x: 1022, y: 350 },
  orphanPos: { x: 640, y: 300 },   // where interrupted work hangs stranded
};

// ---------- effects primitives ----------
function glow(x, y, r, color, alpha) {
  if (alpha <= 0) return;
  const g = ctx.createRadialGradient(x*SX, y*SX, 0, x*SX, y*SX, r*SX);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha;
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x*SX, y*SX, r*SX, 0, 7); ctx.fill();
  ctx.restore();
}
function glow3(x, y, r, color, alpha) {
  if (alpha <= 0) return;
  glow(x, y, r*2.6, color, alpha*0.22);
  glow(x, y, r*1.15, color, alpha*0.55);
  const g = ctx.createRadialGradient(x*SX, y*SX, 0, x*SX, y*SX, r*0.42*SX);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.55, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha*0.9;
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x*SX, y*SX, r*0.42*SX, 0, 7); ctx.fill();
  ctx.restore();
}
function dot(x, y, r, color, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x*SX, y*SX, r*SX, 0, 7); ctx.fill();
  ctx.restore();
  glow(x, y, r*5, color, alpha*0.55);
}
function beam(x1, y1, x2, y2, f, color, alpha) {
  const steps = 26;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < steps; i++) {
    const ff = f - i * 0.012;
    if (ff < 0 || ff > 1) continue;
    const x = lerp(x1, x2, ff), y = lerp(y1, y2, ff);
    const a = alpha * (1 - i/steps) * 0.8;
    const xx = x*SX, yy = y*SX;
    ctx.globalAlpha = a;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(xx, yy, (2.2 - i*0.05)*SX, 0, 7); ctx.fill();
  }
  ctx.restore();
}
function crystal(x, y, size, rot, color, alpha, lit) {
  ctx.save();
  ctx.translate(x*SX, y*SX);
  ctx.rotate(rot);
  const s = size*SX;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = i/6 * Math.PI*2;
    const rr = s * (0.75 + prand(i*7+x) * 0.35);
    const px = Math.cos(a)*rr, py = Math.sin(a)*rr;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath();
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(8,10,18,0.85)');
  ctx.fillStyle = g;
  ctx.globalAlpha = alpha * (lit ? 0.85 : 0.38);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha * (lit ? 1.0 : 0.55);
  ctx.lineWidth = 1.4*SX;
  ctx.stroke();
  ctx.restore();
  glow(x, y, size*(lit ? 3.4 : 2.2), color, alpha * (lit ? 0.55 : 0.18));
  if (lit) glow3(x, y, size*0.9, color, alpha*0.8);
}

// ---------- pseudo-3d crystal: rotating hexagonal bipyramid wireframe ----------
// orthographic projection with depth cueing; faces painted back-to-front (painter's
// algorithm) at low alpha for volume. deterministic in ft — video-safe.
function crystal3d(x, y, size, baseRot, color, alpha, lit, ft, seed) {
  if (alpha <= 0.01) return;
  // vertex model: two apexes + hexagonal ring
  const verts = [];
  verts.push([0, -1.35, 0]);           // 0 top apex
  verts.push([0, 1.35, 0]);            // 1 bottom apex
  for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2;
    verts.push([Math.cos(a), 0, Math.sin(a)]);   // 2..7 ring
  }
  // rotation — slow majestic yaw + slight tumble; each crystal own speed/phase
  const spd = 0.22 + prand(seed * 3.7) * 0.1;
  const yaw = baseRot + ft * spd;
  const tilt = 0.44 + Math.sin(ft * 0.21 + seed * 2.3) * 0.09;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const proj = verts.map(([vx, vy, vz]) => {
    const x1 = vx * cy + vz * sy;
    const z1 = -vx * sy + vz * cy;
    const y2 = vy * ct - z1 * st;
    const z2 = vy * st + z1 * ct;
    return [x1, y2, z2];
  });
  const bobY = Math.sin(ft * 0.5 + seed) * 2.2;
  const cx = x * SX, cyy = (y + bobY) * SX;
  const s = size * SX;
  // faces: [v indices] — 6 upper triangles + 6 lower triangles
  const faces = [];
  for (let i = 0; i < 6; i++) {
    const a = 2 + i, b = 2 + ((i + 1) % 6);
    faces.push([0, a, b]);   // upper
    faces.push([1, b, a]);   // lower
  }
  // painter's sort by mean z (back first)
  const fz = faces.map((f, i) => {
    const z = (proj[f[0]][2] + proj[f[1]][2] + proj[f[2]][2]) / 3;
    return [z, i];
  }).sort((p, q) => p[0] - q[0]);
  ctx.save();
  // faces first — volume
  for (const [z, fi] of fz) {
    const f = faces[fi];
    const depth = (z + 1.5) / 3;   // 0 back — 1 front
    ctx.beginPath();
    f.forEach((vi, k) => {
      const p = proj[vi];
      const px = cx + p[0] * s, py = cyy + p[1] * s;
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    });
    ctx.closePath();
    const g = ctx.createRadialGradient(cx, cyy, 0, cx, cyy, s * 1.5);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(6,8,14,0.9)');
    ctx.fillStyle = g;
    ctx.globalAlpha = alpha * (lit ? 0.5 : 0.3) * (0.4 + depth * 0.6);
    ctx.fill();
  }
  // edges — depth-cued width and alpha
  const edges = [];
  for (let i = 0; i < 6; i++) {
    const a = 2 + i, b = 2 + ((i + 1) % 6);
    edges.push([0, a]); edges.push([1, a]); edges.push([a, b]);
  }
  for (const [ea, eb] of edges) {
    const pa = proj[ea], pb = proj[eb];
    const z = (pa[2] + pb[2]) / 2;
    const depth = (z + 1.5) / 3;
    ctx.beginPath();
    ctx.moveTo(cx + pa[0] * s, cyy + pa[1] * s);
    ctx.lineTo(cx + pb[0] * s, cyy + pb[1] * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = (0.7 + depth * 1.1) * SX * (lit ? 1.25 : 1);
    ctx.globalAlpha = alpha * (lit ? 1.0 : 0.8) * (0.3 + depth * 0.7);
    ctx.stroke();
  }
  // inner glint — the memory core
  if (lit) {
    glow3(x, y + bobY / SX, size * 0.55, color, alpha * 0.85);
  }
  ctx.restore();
  glow(x, y + bobY / SX, size * (lit ? 3.4 : 2.4), color, alpha * (lit ? 0.6 : 0.3));
}

// ---------- events ----------
// window.ECO_EVENTS injected by ecodata-*.js (generated from real shift logs);
// falls back to a small synthetic demo when absent.
const DEFAULT_EVENTS = (window.ECO_EVENTS || [
  { t: 0.5, type: 'memread' }, { t: 1.2, type: 'delegate', site: 0 },
  { t: 2.5, type: 'workpulse', site: 0 }, { t: 3.4, type: 'commit', site: 0 },
  { t: 4.3, type: 'delegate', site: 1 }, { t: 5.6, type: 'refuse', site: 0 },
  { t: 6.8, type: 'merge', site: 1 }, { t: 9.0, type: 'kill' },
  { t: 10.5, type: 'restart' }, { t: 11.0, type: 'orphan' },
  { t: 12.0, type: 'refuse', orphan: true }, { t: 13.4, type: 'orphanmerge' },
]).slice().sort((a, b) => a.t - b.t);

// lattice nodes crystallized from merge events — deterministic layout
function chainNodes(ft) {
  const nodes = [];
  for (let i = 0; i < 14; i++) {
    nodes.push({ x: L.chain0.x + (i%5)*48 + prand(i*3)*18, y: L.chain0.y + Math.floor(i/5)*66 + prand(i*9)*22, size: 11+prand(i)*5, born: -99, old: true });
  }
  const merges = EVENTS.filter(e => e.type === 'merge' || e.type === 'orphanmerge');
  merges.forEach((m, i) => {
    nodes.push({ x: L.chain0.x + ((14+i)%5)*48 + prand(i*31)*18, y: L.chain0.y + Math.floor((14+i)/5)*66 + prand(i*17)*22, size: 13+prand(i*5)*5, born: m.t + 1.2, old: false });
  });
  return nodes;
}

// ---------- worker motes ----------
// delegation motes: heart → site, then hover working.
// carrier motes: ephemeral — one per refuse/merge event, site(or orphan pos) → gate → bounce/pass.
function delegateMotes(t, frozen) {
  const out = [];
  EVENTS.filter(e => e.type === 'delegate').forEach((d, i) => {
    const site = L.sites[d.site || 0];
    const launchT = d.t, travel = 1.6, arrT = launchT + travel;
    let x, y, state;
    if (t < launchT) return;
    if (t < arrT) {
      const f = easeInOut((t - launchT) / travel);
      x = lerp(L.heart.x, site.x, f); y = lerp(L.heart.y, site.y, f) - Math.sin(f*Math.PI)*60;
      state = 'transit';
    } else {
      const wob = prand(i*13) * 6.28;
      x = site.x + Math.cos(t*1.7 + wob) * 10;
      y = site.y + Math.sin(t*1.4 + wob) * 8;
      state = 'working';
    }
    out.push({ x, y, state, hue: C.worker, seed: i*7+3 });
  });
  return out;
}

// carrier animation windows: each refuse/merge is a journey to the membrane
function carriers(t) {
  const out = [];
  EVENTS.forEach((e, idx) => {
    if (e.type !== 'refuse' && e.type !== 'merge' && e.type !== 'orphanmerge') return;
    const dur = 1.9, start = e.t - 0.7;   // carrier leaves slightly before the verdict
    if (t < start || t > e.t + dur) return;
    const isOrphan = e.orphan || e.type === 'orphanmerge' || (e.detail || '').includes('orphan');
    const orig = isOrphan ? L.orphanPos : L.sites[e.site || 0];
    const pass = e.type !== 'refuse';
    let x, y, hue, phase;
    const fTravel = clamp((t - start) / 0.7, 0, 1);          // origin → gate
    if (t < e.t) {
      const f = easeInOut(fTravel);
      x = lerp(orig.x, L.gate.x - 12, f);
      y = lerp(orig.y, 360, f);
      hue = pass ? C.chain : C.worker;
      phase = 'approach';
    } else if (!pass) {
      const f = easeOut(clamp((t - e.t) / 1.2, 0, 1));        // bounce back
      x = lerp(L.gate.x - 12, orig.x - 40, f);
      y = lerp(360, orig.y + 30, f);
      hue = C.refuse;
      phase = 'bounced';
    } else {
      const f = easeInOut(clamp((t - e.t) / 1.2, 0, 1));      // pass through to lattice
      x = lerp(L.gate.x + 6, L.chain0.x - 20, f);
      y = lerp(360, L.chain0.y, f);
      hue = C.chain;
      phase = 'passing';
    }
    out.push({ x, y, hue, phase, seed: idx*3+1, active: true });
  });
  return out;
}

// commit sparkles: small flashes at sites + faint drift toward gate
function commitSparkles(t) {
  const out = [];
  EVENTS.filter(e => e.type === 'commit').forEach((e, idx) => {
    const age = t - e.t;
    if (age < 0 || age > 2.4) return;
    const site = L.sites[e.site || 0];
    const f = age / 2.4;
    const x = lerp(site.x, site.x + 90, f);
    const y = lerp(site.y, site.y - 30, f);
    out.push({ x, y, alpha: (1 - f) * 0.8, flash: age < 0.3, site, seed: idx*11+5 });
  });
  return out;
}

// orphan stranded mote: materializes on orphan event, pulses dimly, resolved by orphanmerge/merge-orphan
function orphanMote(t, frozen) {
  const oe = EVENTS.find(e => e.type === 'orphan');
  if (!oe || t < oe.t) return null;
  const resolved = EVENTS.find(e => (e.type === 'orphanmerge') && e.t > oe.t);
  if (resolved && t >= resolved.t) return null;
  const pulse = 0.5 + 0.3 * Math.sin((frozen ? oe.t : t) * 2.2);
  return { x: L.orphanPos.x, y: L.orphanPos.y, alpha: pulse, since: oe.t };
}

// trails behind moving carriers/delegations — procedural history sampling
function drawTrails(t, frozen) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let back = 0.05; back < 1.0; back += 0.05) {
    const tt = t - back * (frozen ? 0 : 1);
    if (tt < 0) continue;
    carriers(tt).forEach(p => {
      const alpha = 0.45 * (1 - back);
      dot(p.x, p.y, 2.2, p.hue, alpha);
    });
    delegateMotes(tt, frozen).forEach(p => {
      if (p.state !== 'transit') return;
      dot(p.x, p.y, 2.2, p.hue, 0.45 * (1 - back));
    });
  }
  ctx.restore();
}

// ---------- main frame ----------
function seekFrame(t) {
  const killEv = EVENTS.find(e => e.type === 'kill');
  const restartEv = EVENTS.find(e => e.type === 'restart' && (!killEv || e.t > killEv.t));
  // frozen only between kill and restart — then world revives
  const dead = killEv && t >= killEv.t && (!restartEv || t < restartEv.t);
  const freezeF = dead ? clamp((t - killEv.t) / 0.8, 0, 1)
                : (killEv && restartEv && t >= restartEv.t) ? Math.max(0, 1 - (t - restartEv.t) / 1.5) : 0;
  const frozen = dead;
  const ft = frozen ? killEv.t : t;

  // ---- bg ----
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const dw = cv.clientWidth || 1280, dh = cv.clientHeight || 720;
  if (cv.width !== Math.round(dw * dpr) || cv.height !== Math.round(dh * dpr)) {
    cv.width = Math.round(dw * dpr); cv.height = Math.round(dh * dpr);
  }
  const sc = Math.min(cv.width / W, cv.height / H);
  // paint the whole backing store first (incl. letterbox bars) so no stale/unpainted pixels survive
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#04060b';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.setTransform(sc, 0, 0, sc, (cv.width - W * sc) / 2, (cv.height - H * sc) / 2);
  ctx.clearRect(0, 0, W, H);
  const bg = ctx.createRadialGradient(W*0.45, H*0.5, 0, W*0.45, H*0.5, W*0.75);
  bg.addColorStop(0, '#070a12');
  bg.addColorStop(1, '#030408');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

  // nebula ambient fields
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const nebs = [
    [L.heart.x, L.heart.y, 420, '#16244a', 0.16],
    [L.memory.x, L.memory.y, 300, '#2a1845', 0.14],
    [L.chain0.x + 60, L.chain0.y, 380, '#0f2e1e', 0.13],
    [860, 400, 340, '#2e2410', 0.08],
  ];
  for (const [nx, ny, nr, nc, na] of nebs) {
    const g = ctx.createRadialGradient(nx*SX, ny*SX, 0, nx*SX, ny*SX, nr*SX);
    g.addColorStop(0, nc); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.globalAlpha = na * lerp(1, 0.3, freezeF);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(nx*SX, ny*SX, nr*SX, 0, 7); ctx.fill();
  }
  ctx.restore();

  // ambient dust with river drift
  ctx.save();
  for (let i = 0; i < 320; i++) {
    const layer = prand(i*3) < 0.5 ? 0.4 : 1;
    const drift = ft * (2.2 + layer*2.8);
    const x = ((prand(i*7) * 1280 + drift) % 1280) + Math.sin(ft*0.05*layer + i) * 8;
    const y = (prand(i*11) * 720 + Math.cos(ft*0.04*layer + i*2) * 6);
    const a = (0.09 + prand(i*13)*0.22) * layer * (1 - freezeF*0.7);
    ctx.globalAlpha = a;
    ctx.fillStyle = '#8ea8c8';
    ctx.beginPath(); ctx.arc(x*SX, y*SX, (0.8+prand(i)*1.4)*SX*layer, 0, 7); ctx.fill();
  }
  ctx.restore();

  const heartAlpha = lerp(1, 0.2, freezeF);

  // ---- veins: persistent connective tissue ----
  function vein(x1, y1, cx, cy, x2, y2, color, baseAlpha) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = baseAlpha * lerp(1, 0.25, freezeF);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.1*SX;
    ctx.beginPath();
    ctx.moveTo(x1*SX, y1*SX);
    ctx.quadraticCurveTo(cx*SX, cy*SX, x2*SX, y2*SX);
    ctx.stroke();
    ctx.restore();
    if (!frozen) {
      const ph = (ft * 0.45 + prand(x1+x2)) % 1;
      const inv = 1 - ph;
      const px = inv*inv*x1 + 2*inv*ph*cx + ph*ph*x2;
      const py = inv*inv*y1 + 2*inv*ph*cy + ph*ph*y2;
      dot(px, py, 1.8, color, 0.5 * Math.sin(ph*Math.PI) * heartAlpha);
    }
  }
  vein(L.heart.x, L.heart.y, 260, 250, L.memory.x, L.memory.y, C.memory, 0.10);
  L.sites.forEach((s, i) => {
    vein(L.heart.x, L.heart.y, (L.heart.x+s.x)/2, Math.min(L.heart.y, s.y) - 60, s.x, s.y, C.worker, 0.08);
    vein(s.x, s.y, (s.x+L.gate.x)/2 + 30, (s.y+L.chain0.y)/2, L.chain0.x - 10, L.chain0.y, C.chain, 0.06);
  });

  // ---- memory crystal cluster ----
  const memEvents = EVENTS.filter(e => e.type === 'memread' || e.type === 'memwrite').map(e => e.t);
  let memLit = 0.25;
  memEvents.forEach(et => { const d = ft - et; if (d > 0 && d < 1.4) memLit = Math.max(memLit, 1 - d/1.4); });
  const memAlpha = lerp(1, 0.25, freezeF);
  crystal3d(L.memory.x, L.memory.y, 44, 0.3, C.memory, 0.95 * memAlpha, memLit > 0.4, ft, 11);
  crystal3d(L.memory.x - 46, L.memory.y + 34, 26, 0.9, C.memory, 0.75 * memAlpha, memLit > 0.55, ft, 23);
  crystal3d(L.memory.x + 44, L.memory.y + 38, 20, 1.7, C.memory, 0.65 * memAlpha, memLit > 0.7, ft, 37);

  // memory beams: reads flow crystal→agents, writes flow agents→crystal
  EVENTS.filter(e => e.type === 'memread' || e.type === 'memwrite').forEach(e => {
    const d = ft - e.t;
    if (d > 0 && d < 1.2) {
      const a = L.agents[0];
      const f = d/1.2;
      if (e.type === 'memread') beam(L.memory.x, L.memory.y, a.x, a.y, f, C.memory, (1-f) * 0.9 * memAlpha);
      else beam(a.x, a.y, L.memory.x, L.memory.y, f, C.memory, (1-f) * 0.9 * memAlpha);
    }
  });

  // ---- the heart (loop) ----
  const beatRate = 0.9;
  const beat = Math.pow(Math.max(0, Math.sin(ft * beatRate * 6.28)), 6);
  const hr = 58 + beat * 9;
  ctx.save();
  ctx.globalAlpha = (0.5 + beat*0.5) * heartAlpha;
  ctx.strokeStyle = C.heart;
  ctx.lineWidth = 2.2*SX;
  ctx.beginPath(); ctx.arc(L.heart.x*SX, L.heart.y*SX, hr*SX, 0, 7); ctx.stroke();
  ctx.lineWidth = 0.8*SX;
  ctx.globalAlpha *= 0.4;
  ctx.beginPath(); ctx.arc(L.heart.x*SX, L.heart.y*SX, (hr+14)*SX, 0, 7); ctx.stroke();
  ctx.restore();
  glow3(L.heart.x, L.heart.y, 60 + beat*18, C.heart, (0.75 + beat*0.25) * heartAlpha);
  glow(L.heart.x, L.heart.y, 200 + beat*60, C.heart, (0.22 + beat*0.2) * heartAlpha);
  const pulsePhase = (ft * beatRate) % 1;
  if (!frozen) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, 0.3 * (1 - pulsePhase)) * heartAlpha;
    ctx.strokeStyle = C.heart;
    ctx.lineWidth = 1*SX;
    ctx.beginPath(); ctx.arc(L.heart.x*SX, L.heart.y*SX, (hr + pulsePhase*130)*SX, 0, 7); ctx.stroke();
    ctx.restore();
  }

  // restart flash — rebirth shockwave
  if (restartEv) {
    const rd = t - restartEv.t;
    if (rd > 0 && rd < 1.6) {
      ctx.save();
      ctx.globalAlpha = (1 - rd/1.6) * 0.7;
      ctx.strokeStyle = '#cfe8ff';
      ctx.lineWidth = 2.5*SX;
      ctx.beginPath(); ctx.arc(L.heart.x*SX, L.heart.y*SX, (rd*260+20)*SX, 0, 7); ctx.stroke();
      ctx.restore();
      glow(L.heart.x, L.heart.y, 180, '#cfe8ff', (1 - rd/1.6) * 0.5);
    }
  }

  // ---- omega agents constellation ----
  L.agents.forEach((a, i) => {
    const wob = Math.sin(ft*0.9 + i*2.1) * 3;
    const flick = 0.55 + 0.3 * Math.sin(ft*2.3 + i*4.7) + (memLit > 0.5 && i === 0 ? 0.3 : 0);
    glow3(a.x + wob, a.y + Math.cos(ft*0.8+i)*2.5, 6.5, C.omega, Math.min(1, flick*1.3) * heartAlpha);
  });
  ctx.save();
  ctx.globalAlpha = 0.3 * heartAlpha;
  ctx.strokeStyle = C.omega; ctx.lineWidth = 0.7*SX;
  L.agents.forEach(a => {
    ctx.beginPath(); ctx.moveTo(L.heart.x*SX, L.heart.y*SX); ctx.lineTo(a.x*SX, a.y*SX); ctx.stroke();
  });
  ctx.restore();

  // ---- worktree sites ----
  L.sites.forEach((s, i) => {
    const active = EVENTS.some(e => e.site === i && (e.type === 'workpulse' || e.type === 'commit' || e.type === 'delegate') && ft - e.t > 0 && ft - e.t < 2.4);
    const baseA = active ? 0.85 : 0.3;
    ctx.save();
    ctx.globalAlpha = baseA * heartAlpha;
    ctx.strokeStyle = active ? C.worker : '#3a4358';
    ctx.lineWidth = 1.2*SX;
    ctx.setLineDash([4*SX, 5*SX]);
    ctx.beginPath(); ctx.arc(s.x*SX, s.y*SX, 26*SX, 0, 7); ctx.stroke();
    ctx.restore();
    glow(s.x, s.y, 80, C.worker, (active ? 0.45 : 0.12) * heartAlpha);
  });

  // ---- orphan stranded mote ----
  const om = orphanMote(ft, frozen);
  if (om) {
    glow3(om.x, om.y, 8, C.worker, om.alpha * heartAlpha);
    // faint red warning halo — this work is in limbo
    ctx.save();
    ctx.globalAlpha = 0.25 * om.alpha;
    ctx.strokeStyle = C.refuse;
    ctx.setLineDash([3*SX, 4*SX]);
    ctx.lineWidth = 1*SX;
    ctx.beginPath(); ctx.arc(om.x*SX, om.y*SX, 20*SX, 0, 7); ctx.stroke();
    ctx.restore();
  }

  // ---- trails then motes ----
  drawTrails(ft, frozen);
  delegateMotes(ft, frozen).forEach(m => glow3(m.x, m.y, 9, m.hue, 1.0 * heartAlpha));
  carriers(ft).forEach(m => glow3(m.x, m.y, m.phase === 'bounced' ? 11 : 9, m.hue, 1.0 * heartAlpha));
  commitSparkles(ft).forEach(s => {
    if (s.flash) glow3(s.x - 90 * (s.alpha/0.8), s.y + 30 * (s.alpha/0.8), 6, C.worker, s.alpha);
    dot(s.x, s.y, 1.6, C.chain, s.alpha * 0.7);
  });

  // ---- the gate membrane ----
  const gateA = lerp(1, 0.25, freezeF);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const segN = 14;
  for (let s = 0; s <= segN; s++) {
    const yy = L.gate.y0 + (L.gate.y1 - L.gate.y0) * s/segN;
    const edge = Math.min(s/2, (segN-s)/2, 1);
    const wob = Math.sin(yy*0.02 + ft*0.7) * 10;
    const breathe = 0.7 + 0.3*Math.sin(ft*1.1 + s*1.3);
    glow(L.gate.x + wob, yy, 55, C.gate, 0.10 * breathe * edge * gateA);
  }
  for (const off of [-14, -5, 4, 13]) {
    ctx.globalAlpha = (off === -5 || off === 4 ? 0.5 : 0.28) * gateA;
    ctx.strokeStyle = C.gate; ctx.lineWidth = 0.9*SX;
    ctx.beginPath();
    for (let y = L.gate.y0; y <= L.gate.y1; y += 7) {
      const wob = Math.sin(y*0.03 + ft*1.2 + off*2) * 9 + Math.sin(y*0.011 + ft*0.6) * 6;
      const px = (L.gate.x + off + wob)*SX;
      y === L.gate.y0 ? ctx.moveTo(px, y*SX) : ctx.lineTo(px, y*SX);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 26; i++) {
    const py = L.gate.y0 + ((prand(i*31) * 500 + ft * (18 + prand(i)*22)) % (L.gate.y1 - L.gate.y0));
    const px = L.gate.x + Math.sin(py*0.03 + ft + i) * 12 + (prand(i*7)-0.5)*16;
    dot(px, py, 1.1, C.gate, 0.4 * (1 - freezeF*0.8));
  }
  ctx.restore();

  // verdict flashes on the membrane
  EVENTS.filter(e => (e.type === 'refuse' || e.type === 'merge' || e.type === 'orphanmerge') && ft - e.t > 0 && ft - e.t < 1).forEach(e => {
    const d = ft - e.t;
    const color = e.type === 'refuse' ? C.refuse : C.chain;
    glow(L.gate.x, 360, 140 * (1+d), color, (1-d) * 0.85);
  });

  // ---- the chain lattice ----
  chainNodes(ft).forEach((n, i) => {
    if (n.born > 0 && ft < n.born - 1.2) return;   // not yet
    const isNew = n.born > 0 && ft - n.born < 1.5;
    const birthF = n.born > 0 ? easeOut(clamp((ft - (n.born - 1.2))/1.2, 0, 1)) : 1;
    if (birthF <= 0) return;
    const baseA = n.old ? 0.5 : 0.85;
    crystal3d(n.x, n.y, n.size * birthF, prand(i*7)*3, C.chain, Math.min(1, baseA*1.35) * birthF * gateA, isNew || !n.old && prand(i) > 0.4, ft, i * 13 + 5);
    if (i > 0) {
      const nodes = chainNodes(ft);
      const prev = nodes[i-1];
      ctx.save();
      ctx.globalAlpha = (n.old ? 0.3 : 0.5) * birthF * gateA;
      ctx.strokeStyle = C.chain; ctx.lineWidth = 0.8*SX;
      ctx.beginPath(); ctx.moveTo(prev.x*SX, prev.y*SX); ctx.lineTo(n.x*SX, n.y*SX); ctx.stroke();
      ctx.restore();
    }
  });

  // ---- freeze overlay ----
  if (freezeF > 0) {
    ctx.save();
    ctx.globalAlpha = freezeF * 0.32;
    ctx.fillStyle = '#0a0d14';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // ---- vignette ----
  const vg = ctx.createRadialGradient(W/2, H/2, H*0.35, W/2, H/2, H*0.95);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
};



  const EVENTS = (events && events.length ? events : DEFAULT_EVENTS).slice().sort((a, b) => a.t - b.t);
  const duration = opts.duration || Math.max(...EVENTS.map(e => e.t)) + 2;
  const loop = opts.loop !== false;
  const speed = opts.speed || 1;
  let raf = null;
  const t0 = performance.now();
  function tick() {
    const el = (performance.now() - t0) / 1000 * speed;
    const tt = loop ? el % duration : Math.min(el, duration);
    seekFrame(tt);
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);
  return { stop() { if (raf) cancelAnimationFrame(raf); raf = null; }, seek: seekFrame };
}
if (typeof module !== 'undefined') module.exports = { mountOrganism };
