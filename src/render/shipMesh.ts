import * as THREE from 'three';
import { FACTIONS } from '../core/constants';
import type {
  EnemyShip,
  FactionId,
  PlayerShip,
  RouteKind,
  ShipPart,
  Station,
  WeaponArchetype,
} from '../core/types';

function makePolygonShape(points: [number, number][]): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], points[i][1]);
  }
  shape.closePath();
  return shape;
}

function makeShapeMesh(
  points: [number, number][],
  color: number,
  z = 0,
  opacity = 1
): THREE.Mesh {
  const geo = new THREE.ShapeGeometry(makePolygonShape(points));
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.z = z;
  return mesh;
}

function makeRectMesh(
  width: number,
  height: number,
  color: number,
  x: number,
  y: number,
  z = 0,
  opacity = 1
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(width, height);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

export function getLoadoutSignature(player: PlayerShip): string {
  const slotSig = (parts: (ShipPart | null)[]): string =>
    parts
      .map((p) => (p ? `${p.id}:${p.weaponArchetype ?? ''}:${p.tier}:${p.rarity}` : '-'))
      .join('|');
  return [
    player.faction,
    slotSig(player.loadout.weapon),
    slotSig(player.loadout.storage),
    slotSig(player.loadout.thruster),
    slotSig(player.loadout.hull),
    slotSig(player.loadout.utility),
  ].join('::');
}

function buildWeaponMount(archetype: WeaponArchetype, x: number, y: number): THREE.Group {
  const mount = new THREE.Group();
  mount.position.set(x, y, 0.35);

  if (archetype === 'pulse') {
    mount.add(makeRectMesh(7, 2.4, 0x3b4257, 1.5, 0, 0));
    mount.add(makeRectMesh(4.5, 1.6, 0xe8a863, 5.2, 0, 0.05));
  } else if (archetype === 'flak') {
    mount.add(makeRectMesh(5.5, 3.4, 0x4c4244, 1.2, 0, 0));
    mount.add(makeRectMesh(2.5, 4.4, 0xf2e7d3, 4.4, 0, 0.05));
    mount.add(makeRectMesh(1.4, 2.8, 0xd46b54, 5.6, 0, 0.08));
  } else if (archetype === 'rail') {
    mount.add(makeRectMesh(12, 2.1, 0x2d3448, 3.8, 0, 0));
    mount.add(makeRectMesh(7.5, 1.1, 0xd46b54, 6.2, 0, 0.06));
    mount.add(makeRectMesh(2.4, 2.8, 0xe8a863, 0.5, 0, 0.04));
  } else {
    // missile pod
    mount.add(makeRectMesh(6.2, 4.2, 0x465b53, 0.8, 0, 0));
    mount.add(makeRectMesh(1.8, 1.2, 0x7ea88e, 4.2, 1.1, 0.06));
    mount.add(makeRectMesh(1.8, 1.2, 0x7ea88e, 4.2, -1.1, 0.06));
    mount.add(makeRectMesh(1.2, 1.0, 0xf2e7d3, 5.1, 1.1, 0.08));
    mount.add(makeRectMesh(1.2, 1.0, 0xf2e7d3, 5.1, -1.1, 0.08));
  }

  return mount;
}

function createThrusterFlame(x: number, y: number, scale = 1): THREE.Mesh {
  const flameShape = makePolygonShape([
    [0, 2.1 * scale],
    [-10.5 * scale, 0],
    [0, -2.1 * scale],
  ]);
  const geo = new THREE.ShapeGeometry(flameShape);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xf4be72,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, -0.15);
  return mesh;
}

/**
 * Builds a crisp lo-fi top-down player ship oriented along +X (matching Math.atan2(vy, vx)).
 * Visually reflects faction accent + equipped weapon, storage, thruster, hull, and utility parts.
 */
export function buildPlayerShipGroup(player: PlayerShip): THREE.Group {
  const group = new THREE.Group();
  const factionHex = FACTIONS[player.faction].accentHex;
  const cream = 0xf2e7d3;
  const slateDark = 0x262b3d;
  const slateMid = 0x3b4359;

  // Base chassis wings & fuselage (+X forward)
  const wings = makeShapeMesh(
    [
      [11, 0],
      [2, 7.5],
      [-5, 14.5],
      [-12, 13],
      [-9.5, 4.5],
      [-13, 2.5],
      [-13, -2.5],
      [-9.5, -4.5],
      [-12, -13],
      [-5, -14.5],
      [2, -7.5],
    ],
    slateMid,
    0
  );
  group.add(wings);

  // Warm cream main fuselage
  const fuselage = makeShapeMesh(
    [
      [17, 0],
      [7, 4.8],
      [-8, 5.8],
      [-12.5, 3.2],
      [-12.5, -3.2],
      [-8, -5.8],
      [7, -4.8],
    ],
    cream,
    0.15
  );
  group.add(fuselage);

  // Faction wing trim stripes
  group.add(
    makeShapeMesh(
      [
        [1.5, 6.8],
        [-5, 13.4],
        [-9.2, 12.2],
        [-6, 6.0],
      ],
      factionHex,
      0.22
    )
  );
  group.add(
    makeShapeMesh(
      [
        [1.5, -6.8],
        [-5, -13.4],
        [-9.2, -12.2],
        [-6, -6.0],
      ],
      factionHex,
      0.22
    )
  );

  // Nose trim & cockpit canopy
  group.add(
    makeShapeMesh(
      [
        [16.8, 0],
        [10.5, 2.6],
        [10.5, -2.6],
      ],
      factionHex,
      0.24
    )
  );
  group.add(
    makeShapeMesh(
      [
        [9.5, 0],
        [3.5, 2.5],
        [-1.5, 2.0],
        [-1.5, -2.0],
        [3.5, -2.5],
      ],
      slateDark,
      0.28
    )
  );
  group.add(
    makeShapeMesh(
      [
        [8.0, 0],
        [3.4, 1.5],
        [0.4, 1.1],
        [0.4, -1.1],
        [3.4, -1.5],
      ],
      0xf5d9a6,
      0.32
    )
  );

  // Equipped Weapon hardpoints
  const weaponSlots = player.loadout.weapon;
  const hardpoints: [number, number][] = [
    [13, 0],
    [3.5, 10.5],
    [3.5, -10.5],
  ];
  weaponSlots.forEach((part, idx) => {
    if (!part) return;
    const hp = hardpoints[idx % hardpoints.length];
    const archetype = part.weaponArchetype ?? 'pulse';
    group.add(buildWeaponMount(archetype, hp[0], hp[1]));
  });

  // Equipped Storage cargo pods on aft flanks
  const equippedStorage = player.loadout.storage.filter((p): p is ShipPart => p !== null);
  equippedStorage.forEach((part, idx) => {
    const xOff = idx === 0 ? -6.5 : -10.8;
    const yOff = idx === 0 ? 8.6 : 11.4;
    const podColor = part.tier >= 3 ? 0xe8a863 : 0xd46b54;
    for (const sign of [1, -1]) {
      group.add(makeRectMesh(6.4, 3.2, 0x453538, xOff, yOff * sign, 0.25));
      group.add(makeRectMesh(4.2, 2.2, podColor, xOff, yOff * sign, 0.3));
    }
  });

  // Equipped Thruster bells & flames
  const equippedThrusters = player.loadout.thruster.filter((p): p is ShipPart => p !== null);
  const maxThrusterTier = equippedThrusters.reduce((m, p) => Math.max(m, p.tier), 0);
  const bellOffsets: number[] =
    maxThrusterTier >= 3 ? [0, 4.4, -4.4] : equippedThrusters.length > 0 ? [3.2, -3.2] : [0];
  const flameScale = maxThrusterTier >= 3 ? 1.15 : equippedThrusters.length > 0 ? 1.0 : 0.85;
  const thrusterFlames: THREE.Mesh[] = [];

  for (const yBell of bellOffsets) {
    group.add(makeRectMesh(3.4, 3.6, 0x2a2f40, -13.4, yBell, 0.08));
    group.add(makeRectMesh(1.4, 2.4, 0xe8a863, -14.8, yBell, 0.12));
    const flame = createThrusterFlame(-15.2, yBell, flameScale);
    group.add(flame);
    thrusterFlames.push(flame);
  }

  // Equipped Hull armor plates & shield ring
  const equippedHull = player.loadout.hull.filter((p): p is ShipPart => p !== null);
  let shieldRing: THREE.Mesh | null = null;
  if (equippedHull.length > 0) {
    const armorColor = equippedHull.some((p) => p.tier >= 3) ? 0xc9a27e : 0x5c6680;
    for (const sign of [1, -1]) {
      group.add(
        makeShapeMesh(
          [
            [6, 5.2 * sign],
            [-3, 7.6 * sign],
            [-7, 6.2 * sign],
            [1, 4.2 * sign],
          ],
          armorColor,
          0.26
        )
      );
    }

    const shieldGeo = new THREE.RingGeometry(20.5, 22.3, 40);
    const shieldMat = new THREE.MeshBasicMaterial({
      color: factionHex,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    shieldRing = new THREE.Mesh(shieldGeo, shieldMat);
    shieldRing.position.z = 0.45;
    group.add(shieldRing);
  }

  // Equipped Utility dorsal sensor node
  const equippedUtility = player.loadout.utility.filter((p): p is ShipPart => p !== null);
  if (equippedUtility.length > 0) {
    const dishGeo = new THREE.CircleGeometry(2.3, 14);
    const dishMat = new THREE.MeshBasicMaterial({ color: 0x88b7c4 });
    const dish = new THREE.Mesh(dishGeo, dishMat);
    dish.position.set(-4.5, 0, 0.4);
    group.add(dish);
  }

  group.userData.loadoutSignature = getLoadoutSignature(player);
  group.userData.thrusterFlames = thrusterFlames;
  group.userData.shieldRing = shieldRing;
  return group;
}

/**
 * Builds distinct readable enemy silhouettes oriented along +X.
 */
export function buildEnemyShipGroup(enemy: EnemyShip): THREE.Group {
  const group = new THREE.Group();

  if (enemy.kind === 'bandit') {
    // Jagged dark crimson/rust raider with serrated forward prongs
    group.add(
      makeShapeMesh(
        [
          [15, 5.5],
          [4, 2.5],
          [10, 0],
          [4, -2.5],
          [15, -5.5],
          [1, -11.5],
          [-11, -9],
          [-7, 0],
          [-11, 9],
          [1, 11.5],
        ],
        0x5a2829,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [12, 4.4],
          [1, 2.2],
          [-8, 5.5],
          [-5.5, 0],
          [-8, -5.5],
          [1, -2.2],
          [12, -4.4],
          [2, 0],
        ],
        0xd46b54,
        0.15
      )
    );
    group.add(makeRectMesh(4.5, 2.6, 0xe8a863, -2, 0, 0.25));
    const ember = createThrusterFlame(-9.5, 0, 0.75);
    (ember.material as THREE.MeshBasicMaterial).color.setHex(0xd46b54);
    group.add(ember);
  } else if (enemy.kind === 'smuggler') {
    // Sleek amber chevron
    group.add(
      makeShapeMesh(
        [
          [15, 0],
          [-4, 12],
          [-11, 9.5],
          [-6, 0],
          [-11, -9.5],
          [-4, -12],
        ],
        0x5c422c,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [12, 0],
          [-2.5, 8.2],
          [-7.5, 6.2],
          [-3.8, 0],
          [-7.5, -6.2],
          [-2.5, -8.2],
        ],
        0xe8a863,
        0.15
      )
    );
    group.add(makeRectMesh(6.5, 3.2, 0xf2e7d3, 1.5, 0, 0.25));
    group.add(createThrusterFlame(-8.5, 0, 0.7));
  } else if (enemy.kind === 'patrol') {
    // Angular faction corvette
    const isValidFaction =
      enemy.faction === 'solstice' || enemy.faction === 'meridian' || enemy.faction === 'vesper';
    const accent = isValidFaction ? FACTIONS[enemy.faction as FactionId].accentHex : 0x88b7c4;

    group.add(
      makeShapeMesh(
        [
          [15, 0],
          [7, 5.5],
          [-2, 13],
          [-11, 11],
          [-11, -11],
          [-2, -13],
          [7, -5.5],
        ],
        0x2e364a,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [12, 0],
          [4, 4.2],
          [-9, 4.8],
          [-9, -4.8],
          [4, -4.2],
        ],
        0xd9d2c5,
        0.15
      )
    );
    group.add(makeRectMesh(8.5, 3.2, accent, -2, 8.2, 0.22));
    group.add(makeRectMesh(8.5, 3.2, accent, -2, -8.2, 0.22));
    group.add(makeRectMesh(5.5, 2.6, accent, 4.8, 0, 0.25));
    group.add(makeRectMesh(3.2, 4.8, accent, -6.5, 0, 0.24));
    group.add(createThrusterFlame(-11.5, 3.5, 0.65));
    group.add(createThrusterFlame(-11.5, -3.5, 0.65));

    if (enemy.disposition === 'friendly') {
      const friendlyGeo = new THREE.RingGeometry(16.4, 17.8, 32);
      const friendlyMat = new THREE.MeshBasicMaterial({
        color: 0x7ea88e,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const friendlyRing = new THREE.Mesh(friendlyGeo, friendlyMat);
      friendlyRing.position.z = -0.2;
      group.add(friendlyRing);
    }
  } else if (enemy.kind === 'trader') {
    // Wider chunky cargo freighter barge with twin warm cargo containers on flanks
    const hullTint =
      enemy.disposition === 'friendly'
        ? 0x7ea88e
        : enemy.disposition === 'neutral'
        ? 0xd8ceb8
        : 0xd46b54;

    // Dark under-chassis
    group.add(
      makeShapeMesh(
        [
          [16, 0],
          [11, 7.5],
          [-12, 8.5],
          [-14, 5.5],
          [-14, -5.5],
          [-12, -8.5],
          [11, -7.5],
        ],
        0x2a3142,
        0
      )
    );
    // Tinted central freighter deck
    group.add(
      makeShapeMesh(
        [
          [13.5, 0],
          [9, 5.2],
          [-10.5, 5.8],
          [-10.5, -5.8],
          [9, -5.2],
        ],
        hullTint,
        0.15
      )
    );
    // Twin warm cargo containers mounted on flanks
    for (const sign of [1, -1]) {
      group.add(makeRectMesh(4.8, 3.0, 0x454e63, -1.5, 7.4 * sign, 0.1));
      group.add(makeRectMesh(14.0, 5.0, 0x382f35, -1.5, 10.4 * sign, 0.18));
      group.add(makeRectMesh(5.6, 3.2, 0xe8a863, 1.8, 10.4 * sign, 0.25));
      group.add(makeRectMesh(5.4, 3.2, hullTint, -4.8, 10.4 * sign, 0.25));
    }
    // Bridge cockpit
    group.add(makeRectMesh(5.6, 4.2, 0x222736, 6.4, 0, 0.24));
    group.add(makeRectMesh(3.4, 2.4, 0xf2e7d3, 7.0, 0, 0.3));
    group.add(createThrusterFlame(-14.6, 3.4, 0.78));
    group.add(createThrusterFlame(-14.6, -3.4, 0.78));
  } else if (enemy.kind === 'mercenary') {
    // Sharp twin-wing interceptor painted dusk bronze & amber-red (0xe07b53 / 0xe8a863)
    group.add(
      makeShapeMesh(
        [
          [17, 0],
          [8, 4.5],
          [-4, 6.5],
          [-12, 4.2],
          [-10, 0],
          [-12, -4.2],
          [-4, -6.5],
          [8, -4.5],
        ],
        0x543830,
        0
      )
    );
    // Upper & lower swept twin wings in amber-red
    group.add(
      makeShapeMesh(
        [
          [9, 3.6],
          [-1, 13.8],
          [-11.5, 12.0],
          [-5, 5.0],
        ],
        0xe07b53,
        0.14
      )
    );
    group.add(
      makeShapeMesh(
        [
          [9, -3.6],
          [-1, -13.8],
          [-11.5, -12.0],
          [-5, -5.0],
        ],
        0xe07b53,
        0.14
      )
    );
    // Warm amber fuselage spine & wing trim
    group.add(
      makeShapeMesh(
        [
          [15, 0],
          [6, 2.6],
          [-8, 3.0],
          [-8, -3.0],
          [6, -2.6],
        ],
        0xe8a863,
        0.2
      )
    );
    group.add(makeRectMesh(7.5, 1.8, 0xe8a863, -2.5, 9.8, 0.24));
    group.add(makeRectMesh(7.5, 1.8, 0xe8a863, -2.5, -9.8, 0.24));
    // Cockpit visor
    group.add(makeRectMesh(5.2, 2.2, 0x221b24, 5.5, 0, 0.28));
    group.add(makeRectMesh(3.4, 1.2, 0xf2e7d3, 6.2, 0, 0.32));
    group.add(createThrusterFlame(-11.8, 2.6, 0.82));
    group.add(createThrusterFlame(-11.8, -2.6, 0.82));
  } else {
    // 'bounty': larger menacing gunship with glowing amber crown ring
    group.add(
      makeShapeMesh(
        [
          [24, 0],
          [14, 9],
          [3, 19],
          [-13, 17],
          [-18, 8],
          [-14, 0],
          [-18, -8],
          [-13, -17],
          [3, -19],
          [14, -9],
        ],
        0x3b2329,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [20, 0],
          [8, 7],
          [-11, 8.5],
          [-11, -8.5],
          [8, -7],
        ],
        0xd46b54,
        0.15
      )
    );
    // Heavy twin wing cannons
    group.add(makeRectMesh(12, 3.2, 0x262028, 12, 11.5, 0.22));
    group.add(makeRectMesh(12, 3.2, 0x262028, 12, -11.5, 0.22));
    group.add(makeRectMesh(4.5, 2.4, 0xf2e7d3, 17.5, 11.5, 0.28));
    group.add(makeRectMesh(4.5, 2.4, 0xf2e7d3, 17.5, -11.5, 0.28));
    // Core bridge
    group.add(makeRectMesh(7, 4.5, 0xf0c987, 5, 0, 0.3));

    // Glowing amber crown ring
    const crownGeo = new THREE.RingGeometry(24, 27, 24);
    const crownMat = new THREE.MeshBasicMaterial({
      color: 0xe8a863,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const crownRing = new THREE.Mesh(crownGeo, crownMat);
    crownRing.position.z = -0.25;
    group.add(crownRing);
    group.userData.crownRing = crownRing;

    group.add(createThrusterFlame(-16.5, 5, 1.1));
    group.add(createThrusterFlame(-16.5, -5, 1.1));
  }

  // Subtle pale-ice shield ring for any ship with rechargeable shields
  let shieldRing: THREE.Mesh | null = null;
  if (enemy.maxShield > 0) {
    const innerR = enemy.kind === 'bounty' ? 28.5 : enemy.kind === 'trader' ? 21.0 : 19.2;
    const shieldGeo = new THREE.RingGeometry(innerR, innerR + 2.0, 36);
    const shieldMat = new THREE.MeshBasicMaterial({
      color: 0x8ecde0,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    shieldRing = new THREE.Mesh(shieldGeo, shieldMat);
    shieldRing.position.z = 0.45;
    group.add(shieldRing);
  }
  group.userData.shieldRing = shieldRing;

  return group;
}

/**
 * Builds a rotating octagonal lo-fi orbital station hub with warm docking lights.
 */
export function buildStationGroup(station: Station): THREE.Group {
  const group = new THREE.Group();
  const r = Math.max(24, station.radius);

  const primaryLight = station.isBlackMarket ? 0xd46b54 : 0xe8a863;
  const secondaryLight = station.isBlackMarket ? 0xe8a863 : 0x7ea88e;

  // Outer octagonal orbital ring
  const outerRingGroup = new THREE.Group();
  const ringGeo = new THREE.RingGeometry(r * 0.68, r * 0.96, 8);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x3b4359,
    side: THREE.DoubleSide,
  });
  outerRingGroup.add(new THREE.Mesh(ringGeo, ringMat));

  const rimGeo = new THREE.RingGeometry(r * 0.93, r * 1.0, 8);
  const rimMat = new THREE.MeshBasicMaterial({
    color: station.isBlackMarket ? 0x8f4739 : 0xc9a27e,
    side: THREE.DoubleSide,
  });
  const rimMesh = new THREE.Mesh(rimGeo, rimMat);
  rimMesh.position.z = 0.05;
  outerRingGroup.add(rimMesh);

  // 8 perimeter docking lights
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const dotGeo = new THREE.CircleGeometry(2.6, 10);
    const dotMat = new THREE.MeshBasicMaterial({
      color: i % 2 === 0 ? primaryLight : secondaryLight,
    });
    const dot = new THREE.Mesh(dotGeo, dotMat);
    dot.position.set(Math.cos(a) * r * 0.83, Math.sin(a) * r * 0.83, 0.12);
    outerRingGroup.add(dot);
  }
  group.add(outerRingGroup);

  // Cross-spokes & inner docking core
  const innerHub = new THREE.Group();
  innerHub.add(makeRectMesh(r * 1.55, 4.2, 0x2a3042, 0, 0, -0.05));
  innerHub.add(makeRectMesh(4.2, r * 1.55, 0x2a3042, 0, 0, -0.05));

  const coreGeo = new THREE.CircleGeometry(r * 0.38, 8);
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xf2e7d3 });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.position.z = 0.15;
  innerHub.add(core);

  const beaconGeo = new THREE.CircleGeometry(r * 0.16, 16);
  const beaconMat = new THREE.MeshBasicMaterial({ color: primaryLight });
  const beacon = new THREE.Mesh(beaconGeo, beaconMat);
  beacon.position.z = 0.22;
  innerHub.add(beacon);

  group.add(innerHub);

  group.userData.outerRing = outerRingGroup;
  group.userData.innerHub = innerHub;
  return group;
}

/**
 * Tiny glowing lo-fi freighter barge oriented along +X.
 */
export function buildCourierGroup(kind: RouteKind): THREE.Group {
  const group = new THREE.Group();
  const cargoColor =
    kind === 'trade' ? 0xe8a863 : kind === 'refining' ? 0x9ec4a3 : 0xd98c5f;

  if (kind === 'trade') {
    const haloDisc = new THREE.Mesh(
      new THREE.CircleGeometry(13.5, 24),
      new THREE.MeshBasicMaterial({
        color: 0xe8a863,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );
    haloDisc.position.z = -0.15;
    group.add(haloDisc);

    const haloRing = new THREE.Mesh(
      new THREE.RingGeometry(12.2, 13.5, 24),
      new THREE.MeshBasicMaterial({
        color: 0xe8a863,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    haloRing.position.z = -0.1;
    group.add(haloRing);

    group.scale.setScalar(1.25);
  }

  group.add(
    makeShapeMesh(
      [
        [9.5, 0],
        [4.5, 3.8],
        [-8.5, 3.8],
        [-8.5, -3.8],
        [4.5, -3.8],
      ],
      0xd8cdb8,
      0
    )
  );
  group.add(makeRectMesh(4.2, 4.6, cargoColor, -1.5, 0, 0.12));
  group.add(makeRectMesh(3.0, 4.6, kind === 'trade' ? 0xf2e7d3 : 0xe8a863, -5.6, 0, 0.12));

  const glowGeo = new THREE.CircleGeometry(2.1, 10);
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xf4be72,
    transparent: true,
    opacity: 0.85,
  });
  const thruster = new THREE.Mesh(glowGeo, glowMat);
  thruster.position.set(-9.6, 0, -0.05);
  group.add(thruster);

  return group;
}

/**
 * Tiny glowing cream/amber descent probe capsule oriented along +X.
 */
export function buildProbeGroup(): THREE.Group {
  const group = new THREE.Group();

  group.add(
    makeShapeMesh(
      [
        [7.5, 0],
        [1.5, 3.2],
        [-5.5, 2.2],
        [-5.5, -2.2],
        [1.5, -3.2],
      ],
      0xf2e7d3,
      0.1
    )
  );
  group.add(makeRectMesh(2.5, 4.4, 0xe8a863, -1.8, 0, 0.15));

  const haloGeo = new THREE.CircleGeometry(7.5, 16);
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xe8a863,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.position.z = -0.05;
  group.add(halo);

  return group;
}

/**
 * Recursively disposes geometries and materials inside a Three.js Group.
 */
export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat) {
      mat.dispose();
    }
  });
}
