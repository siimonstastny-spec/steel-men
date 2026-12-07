// STEEL MEN: Crew - placeholder cosmetic pieces (block C18), drawn while the GLB of the modeller is missing (or failed to load).
// Same contract as a loaded piece: parts [{ geometry, material, matrix }] around the origin = the base centre on the mount point,
// +Y up, +Z forward (like the RTS models). Sizes are in head units (1 = the head height of the mech type): the piece says
// `relative: true` and MechModel scales it by the head unit. Built once per CosmeticLibrary (load time), never per frame.
import * as THREE from 'three';
import { COSMETICS_VIEW } from '../config/cosmetics.js';

const DEG = Math.PI / 180;
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/**
 * Big bunny ears: two long flat ears, the left one straight, the right one folded forward half way. Outer side = material body,
 * inner side = material team (x the team paint). Returns { parts, geometries, materials } (the caller owns and disposes them).
 */
function bunnyEars() {
  const P = COSMETICS_VIEW.placeholder;
  const B = P.bunnyEars;
  const body = new THREE.MeshStandardMaterial({ name: 'body', color: P.bodyColor, roughness: P.roughness, metalness: P.metalness });
  const team = new THREE.MeshStandardMaterial({ name: 'team', color: P.teamColor, roughness: P.roughness, metalness: P.metalness });
  // one capsule of length 1 (end to end, radius scaled per part), centred: parts scale it to their length
  const capsule = new THREE.CapsuleGeometry(B.radius, Math.max(0.01, 1 - 2 * B.radius), P.capSegments, P.radialSegments);
  const parts = [];
  // a segment: from the base point `at` along the local +Y turned by (rx, rz) degrees, `length` long
  const segment = (at, length, rx, rz) => {
    _e.set(rx * DEG, 0, rz * DEG);
    _q.setFromEuler(_e);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(_q);
    const tip = at.clone().addScaledVector(up, length);
    for (const inner of [false, true]) {
      const k = inner ? B.innerScale : 1;
      _p.copy(at).addScaledVector(up, length / 2);
      if (inner) _p.z += B.innerForward;   // the inner side sits a little in front of the outer side
      _s.set(k, length * (inner ? (1 + B.innerScale) / 2 : 1), B.depthScale * (inner ? B.innerScale : 1));
      parts.push({ geometry: capsule, material: inner ? team : body, matrix: new THREE.Matrix4().compose(_p, _q, _s) });
    }
    return tip;
  };
  // left ear (+X = the model's left: the RTS models face +Z), straight, splayed outwards
  segment(new THREE.Vector3(B.spacing, 0, 0), B.length, 0, -B.splayDeg);
  // right ear: lower part splayed, upper part folded forward
  const knee = segment(new THREE.Vector3(-B.spacing, 0, 0), B.lowerLength, 0, B.splayDeg);
  segment(knee, B.upperLength, B.foldDeg, B.splayDeg);
  return { parts, geometries: [capsule], materials: [body, team] };
}

/** Builders by the `placeholder` name of data/cosmetics.json */
export const PLACEHOLDERS = Object.freeze({ bunnyEars });

/** A placeholder piece by name, or null when there is no such builder */
export function buildPlaceholder(name) {
  const build = Object.hasOwn(PLACEHOLDERS, name) ? PLACEHOLDERS[name] : null;
  return build ? build() : null;
}
