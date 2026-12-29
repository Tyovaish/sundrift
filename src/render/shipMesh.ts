import * as THREE from 'three';
import type {
  EnemyShip,
  PlayerShip,
  ShipPart,
  SpaceMine,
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

export function getLoadoutSignature(player: PlayerShip, accentHex = 0xe8a863): string {
  const slotSig = (parts: (ShipPart | null)[]): string =>
    parts
      .map((p) => (p ? `${p.id}:${p.weaponArchetype ?? ''}:${p.tier}:${p.rarity}` : '-'))
      .join('|');
  return [
    accentHex.toString(16),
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
 * Visually reflects custom faction accent + equipped weapon, storage, thruster, hull, and utility parts.
 */
export function buildPlayerShipGroup(player: PlayerShip, accentHex = 0xe8a863): THREE.Group {
  const group = new THREE.Group();
  const factionHex = accentHex;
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

  group.userData.loadoutSignature = getLoadoutSignature(player, accentHex);
  group.userData.thrusterFlames = thrusterFlames;
  group.userData.shieldRing = shieldRing;
  return group;
}

/**
 * Builds distinct readable enemy & allied defense ship silhouettes oriented along +X.
 */
export function buildEnemyShipGroup(enemy: EnemyShip, playerAccentHex = 0xe8a863): THREE.Group {
  const group = new THREE.Group();

  if (enemy.kind === 'defense_ship') {
    // Sleek allied planetary defense interceptor / escort frigate in player's custom faction color
    const isHeavy = enemy.tier >= 3;
    const scale = isHeavy ? 1.16 : 0.96;
    group.scale.setScalar(scale);

    group.add(
      makeShapeMesh(
        [
          [16, 0],
          [6, 6.5],
          [-3, 13.5],
          [-11, 11.5],
          [-8, 3.5],
          [-12, 0],
          [-8, -3.5],
          [-11, -11.5],
          [-3, -13.5],
          [6, -6.5],
        ],
        0x2a3347,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [14, 0],
          [5, 4.0],
          [-8, 4.5],
          [-9, 0],
          [-8, -4.5],
          [5, -4.0],
        ],
        0xf2e7d3,
        0.15
      )
    );
    // Custom faction wing stripes & nose trim
    group.add(makeRectMesh(8.5, 2.8, playerAccentHex, -2.5, 8.6, 0.22));
    group.add(makeRectMesh(8.5, 2.8, playerAccentHex, -2.5, -8.6, 0.22));
    group.add(makeRectMesh(6.0, 2.4, playerAccentHex, 6.8, 0, 0.24));
    group.add(makeRectMesh(3.4, 2.0, 0x88b7c4, 1.5, 0, 0.28));
    group.add(createThrusterFlame(-11.8, 3.4, 0.78));
    group.add(createThrusterFlame(-11.8, -3.4, 0.78));

    const friendlyGeo = new THREE.RingGeometry(16.6, 18.2, 32);
    const friendlyMat = new THREE.MeshBasicMaterial({
      color: playerAccentHex,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const friendlyRing = new THREE.Mesh(friendlyGeo, friendlyMat);
    friendlyRing.position.z = -0.2;
    group.add(friendlyRing);
  } else if (enemy.kind === 'escort_npc') {
    // Civilian frontier convoy transport in warm cream & sage with glowing amber cargo bays
    group.scale.setScalar(1.12);

    // Wide twin-hull freighter frame
    group.add(
      makeShapeMesh(
        [
          [16, 0],
          [11, 6.2],
          [-10, 8.8],
          [-14.5, 6.5],
          [-14.5, -6.5],
          [-10, -8.8],
          [11, -6.2],
        ],
        0x2e3b40,
        0
      )
    );
    // Warm cream main fuselage
    group.add(
      makeShapeMesh(
        [
          [14.5, 0],
          [9.5, 4.4],
          [-11, 5.2],
          [-13, 3.0],
          [-13, -3.0],
          [-11, -5.2],
          [9.5, -4.4],
        ],
        0xf2e7d3,
        0.14
      )
    );
    // Sage convoy identification stripes & cockpit
    group.add(makeRectMesh(12.5, 2.2, 0x7ea88e, -2.0, 6.2, 0.2));
    group.add(makeRectMesh(12.5, 2.2, 0x7ea88e, -2.0, -6.2, 0.2));
    group.add(makeRectMesh(4.6, 5.2, 0xe8a863, -4.5, 0, 0.22));
    group.add(makeRectMesh(3.4, 5.2, 0x7ea88e, 1.5, 0, 0.22));
    group.add(makeRectMesh(3.8, 2.4, 0x88b7c4, 9.2, 0, 0.26));

    // Soft twin thruster plumes
    group.add(createThrusterFlame(-14.6, 3.8, 0.72));
    group.add(createThrusterFlame(-14.6, -3.8, 0.72));

    // Soft sage escort halo
    const escortHalo = new THREE.Mesh(
      new THREE.RingGeometry(18.5, 20.4, 36),
      new THREE.MeshBasicMaterial({
        color: 0x7ea88e,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    escortHalo.position.z = -0.2;
    group.add(escortHalo);
  } else if (enemy.enemyClass === 'scout') {
    // Compact, sharp dart/needle silhouette (~0.75x size) in dark rust + bright amber nose + fast thruster flame
    group.add(
      makeShapeMesh(
        [
          [13.5, 0],
          [2.5, 3.8],
          [-5.5, 7.6],
          [-8.5, 6.2],
          [-6.2, 0],
          [-8.5, -6.2],
          [-5.5, -7.6],
          [2.5, -3.8],
        ],
        0x4d2224,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [11.0, 0],
          [1.5, 2.5],
          [-5.8, 4.6],
          [-4.2, 0],
          [-5.8, -4.6],
          [1.5, -2.5],
        ],
        0xb8523d,
        0.14
      )
    );
    // Bright amber needle nose
    group.add(
      makeShapeMesh(
        [
          [14.0, 0],
          [6.8, 1.9],
          [6.8, -1.9],
        ],
        0xe8a863,
        0.22
      )
    );
    group.add(makeRectMesh(3.8, 1.5, 0xf2e7d3, 1.8, 0, 0.26));
    const fastFlame = createThrusterFlame(-7.8, 0, 0.92);
    (fastFlame.material as THREE.MeshBasicMaterial).color.setHex(0xffc66d);
    group.add(fastFlame);
  } else if (enemy.enemyClass === 'pack') {
    // Sleek swept-wing wolfpack raider (~0.88x size) with distinct twin amber wing chevrons
    group.add(
      makeShapeMesh(
        [
          [14.0, 0],
          [4.5, 4.4],
          [-4.5, 10.6],
          [-10.2, 8.8],
          [-6.5, 0],
          [-10.2, -8.8],
          [-4.5, -10.6],
          [4.5, -4.4],
        ],
        0x4f2428,
        0
      )
    );
    group.add(
      makeShapeMesh(
        [
          [11.5, 0],
          [3.5, 2.8],
          [-7.5, 3.6],
          [-5.2, 0],
          [-7.5, -3.6],
          [3.5, -2.8],
        ],
        0xd46b54,
        0.14
      )
    );
    // Twin amber wing chevrons for immediate squad recognition
    for (const sign of [1, -1]) {
      group.add(
        makeShapeMesh(
          [
            [3.2, 4.2 * sign],
            [-3.8, 9.6 * sign],
            [-7.6, 8.4 * sign],
            [-1.8, 3.8 * sign],
          ],
          0xe8a863,
          0.22
        )
      );
    }
    group.add(makeRectMesh(4.4, 2.0, 0xf2e7d3, 3.2, 0, 0.26));
    const flame = createThrusterFlame(-8.5, 0, 0.78);
    (flame.material as THREE.MeshBasicMaterial).color.setHex(0xf4be72);
    group.add(flame);
  } else if (enemy.enemyClass === 'dreadnought') {
    // Large imposing multi-hull capital warship (~1.55x size) with central armored spine/bridge
    group.add(
      makeShapeMesh(
        [
          [33, 0],
          [24, 9.5],
          [14, 17],
          [-10, 19],
          [-26, 14],
          [-29, 7],
          [-24, 0],
          [-29, -7],
          [-26, -14],
          [-10, -19],
          [14, -17],
          [24, -9.5],
        ],
        0x2e1f26,
        0
      )
    );
    // Twin flanking armored outrigger hulls
    for (const sign of [1, -1]) {
      group.add(
        makeShapeMesh(
          [
            [20, 11.5 * sign],
            [11, 16.5 * sign],
            [-16, 16.5 * sign],
            [-23, 11.5 * sign],
            [-20, 6.5 * sign],
            [14, 6.5 * sign],
          ],
          0x4d2a2d,
          0.1
        )
      );
      group.add(makeRectMesh(20, 3.2, 0xd46b54, -2, 12.2 * sign, 0.18));
    }
    // Central armored spine & prow
    group.add(
      makeShapeMesh(
        [
          [31, 0],
          [21, 6.2],
          [-22, 7.2],
          [-24, 0],
          [-22, -7.2],
          [21, -6.2],
        ],
        0x613537,
        0.16
      )
    );
    group.add(makeRectMesh(28, 6.4, 0xd46b54, 1, 0, 0.22));
    group.add(makeRectMesh(12, 4.8, 0x221b24, -4, 0, 0.28));
    group.add(makeRectMesh(7.5, 2.8, 0xf0c987, -2.5, 0, 0.32));
    group.add(makeRectMesh(6.0, 2.2, 0xe8a863, 21, 0, 0.28));

    // Twin main aft thrusters
    group.add(createThrusterFlame(-26.5, 5.2, 1.3));
    group.add(createThrusterFlame(-26.5, -5.2, 1.3));

    // Breakable external child THREE.Group meshes matching enemy.breakableParts
    const breakableMeshes: Record<string, THREE.Object3D> = {};
    const parts = enemy.breakableParts ?? [];
    for (const part of parts) {
      const partGroup = new THREE.Group();
      partGroup.position.set(part.offsetX, part.offsetY, 0.25);

      if (part.id === 'port_cannon') {
        partGroup.add(makeRectMesh(12, 6.5, 0x3b2a30, 0, 0, 0));
        partGroup.add(makeRectMesh(9, 2.0, 0xd46b54, 4.5, 1.6, 0.06));
        partGroup.add(makeRectMesh(9, 2.0, 0xd46b54, 4.5, -1.6, 0.06));
        partGroup.add(makeRectMesh(2.8, 1.6, 0xf2e7d3, 8.8, 1.6, 0.08));
        partGroup.add(makeRectMesh(2.8, 1.6, 0xf2e7d3, 8.8, -1.6, 0.08));
      } else if (part.id === 'starboard_missile') {
        partGroup.add(makeRectMesh(11, 7.2, 0x3b3532, 0, 0, 0));
        partGroup.add(makeRectMesh(6.5, 4.8, 0xe8a863, 0.5, 0, 0.05));
        for (const my of [-1.8, 0, 1.8]) {
          partGroup.add(makeRectMesh(2.8, 1.2, 0xd46b54, 5.4, my, 0.08));
        }
      } else if (part.id === 'shield_pylon') {
        partGroup.add(makeRectMesh(10, 6.4, 0x2f3b4d, 0, 0, 0));
        const pylonCore = new THREE.Mesh(
          new THREE.CircleGeometry(3.0, 12),
          new THREE.MeshBasicMaterial({ color: 0x8ecde0 })
        );
        pylonCore.position.z = 0.06;
        partGroup.add(pylonCore);
        partGroup.add(makeRectMesh(7, 1.6, 0xf2e7d3, 0, 0, 0.08));
      } else if (part.id === 'thruster_wing') {
        partGroup.add(
          makeShapeMesh(
            [
              [6, 3.2],
              [-7, 6.4],
              [-10, 1.8],
              [-6, -3.2],
            ],
            0x4d2a2d,
            0
          )
        );
        partGroup.add(makeRectMesh(6.5, 3.4, 0xe8a863, -2.5, 0.5, 0.05));
        const wingFlame = createThrusterFlame(-9.5, 1.2, 0.95);
        partGroup.add(wingFlame);
      } else {
        partGroup.add(makeRectMesh(9, 5, 0xe8a863, 0, 0, 0));
      }

      partGroup.visible = !part.broken;
      group.add(partGroup);
      breakableMeshes[part.id] = partGroup;
    }
    group.userData.breakableMeshes = breakableMeshes;
  } else if (enemy.kind === 'bandit') {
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
    // Angular corvette
    const accent =
      enemy.faction === 'player'
        ? playerAccentHex
        : enemy.faction === 'bandit'
          ? 0xd46b54
          : 0x88b7c4;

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
    const innerR =
      enemy.enemyClass === 'dreadnought'
        ? 38
        : enemy.enemyClass === 'scout'
        ? 14.5
        : enemy.enemyClass === 'pack'
        ? 17.5
        : enemy.kind === 'bounty'
        ? 28.5
        : enemy.kind === 'trader'
        ? 21.0
        : 19.2;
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
export function buildCourierGroup(): THREE.Group {
  const group = new THREE.Group();
  const cargoColor = 0xe8a863;

  const haloDisc = new THREE.Mesh(
    new THREE.CircleGeometry(13.5, 24),
    new THREE.MeshBasicMaterial({
      color: 0xe8a863,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    }),
  );
  haloDisc.position.z = -0.15;
  group.add(haloDisc);

  const haloRing = new THREE.Mesh(
    new THREE.RingGeometry(12.2, 13.5, 24),
    new THREE.MeshBasicMaterial({
      color: 0xe8a863,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  haloRing.position.z = -0.1;
  group.add(haloRing);

  group.scale.setScalar(1.2);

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
  group.add(makeRectMesh(3.0, 4.6, 0xf2e7d3, -5.6, 0, 0.12));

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
 * Builds an orbital mine with spiked octagonal body, glowing core, blast warning ring, and fuse ring.
 */
export function buildMineGroup(mine: SpaceMine, isFriendly: boolean): THREE.Group {
  const group = new THREE.Group();
  const primaryAccent = isFriendly ? 0x7ea88e : 0xd46b54;
  const secondaryAccent = isFriendly ? 0x88b7c4 : 0xe8a863;

  const bodyGroup = new THREE.Group();

  // 8 radial prongs
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const prong = new THREE.Group();
    prong.rotation.z = angle;
    prong.add(makeRectMesh(4.8, 1.8, 0x3b4359, 8.2, 0, 0));
    prong.add(makeRectMesh(1.8, 1.6, primaryAccent, 10.6, 0, 0.05));
    bodyGroup.add(prong);
  }

  // Dark slate/iron octagonal body
  const bodyMesh = new THREE.Mesh(
    new THREE.CircleGeometry(7.2, 8),
    new THREE.MeshBasicMaterial({ color: 0x262b3d })
  );
  bodyMesh.position.z = 0.06;
  bodyGroup.add(bodyMesh);

  const rimMesh = new THREE.Mesh(
    new THREE.RingGeometry(5.6, 7.2, 8),
    new THREE.MeshBasicMaterial({
      color: primaryAccent,
      side: THREE.DoubleSide,
    })
  );
  rimMesh.position.z = 0.1;
  bodyGroup.add(rimMesh);

  group.add(bodyGroup);

  // Glowing inner core mesh
  const coreMesh = new THREE.Mesh(
    new THREE.CircleGeometry(3.2, 12),
    new THREE.MeshBasicMaterial({
      color: secondaryAccent,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    })
  );
  coreMesh.position.z = 0.18;
  group.add(coreMesh);

  // Translucent blast-radius warning circle (unit radius scaled to mine.blastRadius, initially hidden)
  const blastWarning = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1.0, 48),
    new THREE.MeshBasicMaterial({
      color: primaryAccent,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  blastWarning.scale.setScalar(mine.blastRadius);
  blastWarning.position.z = -0.3;
  blastWarning.visible = false;
  group.add(blastWarning);

  // Fuse progress ring (unit radius, initially hidden)
  const fuseRing = new THREE.Mesh(
    new THREE.RingGeometry(0.9, 1.0, 48),
    new THREE.MeshBasicMaterial({
      color: 0xff5533,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  fuseRing.scale.setScalar(mine.blastRadius);
  fuseRing.position.z = -0.2;
  fuseRing.visible = false;
  group.add(fuseRing);

  group.userData.bodyGroup = bodyGroup;
  group.userData.coreMesh = coreMesh;
  group.userData.blastWarning = blastWarning;
  group.userData.fuseRing = fuseRing;
  return group;
}

/**
 * Builds a drifting derelict wreckage cluster for Debris Salvage Field events.
 */
export function buildDebrisFieldGroup(ring: number): THREE.Group {
  const group = new THREE.Group();
  const accent = ring >= 3 ? 0xd46b54 : 0xe8a863;

  // Inner salvageable derelict core (cracked freighter section)
  const coreGroup = new THREE.Group();
  coreGroup.add(
    makeShapeMesh(
      [
        [18, 4],
        [9, 13],
        [-14, 11],
        [-19, -2],
        [-8, -14],
        [12, -10],
      ],
      0x343a4c,
      0
    )
  );
  coreGroup.add(
    makeShapeMesh(
      [
        [14, 2],
        [6, 9],
        [-10, 7],
        [-13, -3],
        [-4, -9],
        [9, -6],
      ],
      0x585e72,
      0.08
    )
  );
  // Broken solar strut & hull rib
  coreGroup.add(makeRectMesh(26, 3.2, 0x262b3d, 3, -4, 0.14));
  coreGroup.add(makeRectMesh(3.4, 22, 0xc9a27e, -5, 2, 0.16));

  // Glowing salvage core beacon
  const beaconCore = new THREE.Mesh(
    new THREE.CircleGeometry(5.8, 16),
    new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    })
  );
  beaconCore.position.set(1, 0, 0.24);
  coreGroup.add(beaconCore);
  group.add(coreGroup);

  // Orbiting debris shards & cargo containers
  const shardsGroup = new THREE.Group();
  const shardSpecs: { x: number; y: number; rot: number; w: number; h: number; color: number }[] = [
    { x: 46, y: 22, rot: 0.4, w: 15, h: 7, color: 0x454c61 },
    { x: -48, y: 34, rot: -0.7, w: 13, h: 6, color: 0xd8cdb8 },
    { x: 34, y: -44, rot: 1.1, w: 12, h: 8, color: accent },
    { x: -38, y: -40, rot: 0.25, w: 16, h: 6, color: 0x3b4359 },
    { x: 66, y: -14, rot: -0.5, w: 10, h: 5, color: 0x7ea88e },
    { x: -64, y: -6, rot: 0.85, w: 11, h: 5, color: 0xc9a27e },
    { x: 6, y: 58, rot: -0.2, w: 14, h: 5, color: 0x4d546a },
    { x: -10, y: -62, rot: 0.65, w: 11, h: 6, color: 0xe8a863 },
  ];
  for (const s of shardSpecs) {
    const piece = new THREE.Group();
    piece.position.set(s.x, s.y, 0.05);
    piece.rotation.z = s.rot;
    piece.add(makeRectMesh(s.w, s.h, 0x242938, 0, 0, 0));
    piece.add(makeRectMesh(s.w * 0.72, s.h * 0.62, s.color, 0.5, 0, 0.05));
    shardsGroup.add(piece);
  }
  group.add(shardsGroup);

  group.userData.coreGroup = coreGroup;
  group.userData.shardsGroup = shardsGroup;
  group.userData.beaconCore = beaconCore;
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
