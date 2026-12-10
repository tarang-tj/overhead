// Look Up signal look: every Amazon Leo and Starlink satellite glows by its
// average path loss from the observer (web/orbit/signal.js, 3GPP TR 38.811 via
// OpenNTN on NVIDIA Sionna), and the strongest one right now wears a ring.
import * as THREE from "three";
import { IDX_LEO, IDX_STARLINK } from "./categories.js";
import { enuBasisEci, observerEci } from "./frames.js";
import { linkLoss, lossBounds, signalSweep } from "../orbit/signal.js";

const RING_VERT = `uniform float size; void main(){ gl_PointSize = size; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`;
const RING_FRAG = `uniform vec3 color; uniform float pulse;
void main(){ float r = length(gl_PointCoord-0.5); float a = smoothstep(0.36,0.41,r)*smoothstep(0.5,0.45,r);
  if (a < 0.01) discard; gl_FragColor = vec4(color, a*(0.65+0.35*pulse)); }`;

export function createSignalGlow({ sats, satsObj, table, pixelRatio = 1 }) {
  const n = sats.length;
  const q = new Float32Array(n).fill(-1);
  const bounds = table ? lossBounds(table) : null;
  const cat = satsObj.categoryIdx;
  // Leo/Starlink only, and only categories the legend filter shows (no ring on a hidden point).
  const include = (i) => (cat[i] === IDX_LEO || cat[i] === IDX_STARLINK) && (!satsObj.shown || !!satsObj.shown[cat[i]]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3), 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { size: { value: 30 * pixelRatio }, color: { value: new THREE.Color(1, 0.93, 0.7) }, pulse: { value: 1 } },
    vertexShader: RING_VERT, fragmentShader: RING_FRAG, transparent: true, depthWrite: false, depthTest: false,
  });
  const ring = new THREE.Points(geo, mat);
  ring.frustumCulled = false;
  ring.renderOrder = 21;
  ring.visible = false;

  let active = false, best = -1, now = null, tmp = new THREE.Vector3();

  return {
    obj: ring,
    available: !!bounds,
    /** Turn the signal look on (Look Up) or off (back to the plain colours). */
    setActive(on) {
      active = !!on && !!bounds;
      ring.visible = false;
      if (!active) best = -1;
    },
    get active() { return active; },
    /** One propagation sweep: recompute every satellite's signal and recolour. */
    onSweep(positions, date, obs) {
      if (!active || !positions) return;
      const o = observerEci(obs.latDeg, obs.lonDeg, obs.heightKm || 0, date);
      const up = enuBasisEci(obs.latDeg, obs.lonDeg, date).up;
      best = signalSweep(positions, n, o, up, include, table, bounds, q);
      satsObj.applySignal(q);
      if (best >= 0) {
        const dx = positions[3 * best] - o.x, dy = positions[3 * best + 1] - o.y, dz = positions[3 * best + 2] - o.z;
        const range = Math.hypot(dx, dy, dz);
        const el = (Math.asin((dx * up.x + dy * up.y + dz * up.z) / range) * 180) / Math.PI;
        now = { noradId: sats[best].noradId, name: sats[best].name, category: sats[best].category, ...linkLoss(table, el, range) };
      } else now = null;
    },
    /** Per frame: keep the ring on the strongest satellite's interpolated position. */
    frame(tMs) {
      ring.visible = active && best >= 0;
      if (!ring.visible) return;
      satsObj.positionOf(best, tmp);
      geo.attributes.position.setXYZ(0, tmp.x, tmp.y, tmp.z);
      geo.attributes.position.needsUpdate = true;
      mat.uniforms.pulse.value = 0.5 + 0.5 * Math.sin(tMs / 420);
    },
    /** The strongest link right now, or null: { noradId, name, category, elDeg, rangeKm, totalDb, ... }. */
    strongest: () => (active ? now : null),
    bounds: () => bounds,
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
