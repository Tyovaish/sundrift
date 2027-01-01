import * as THREE from 'three';
import {
  BIOME_PALETTES,
  getMaxSafeRing,
  getRingBoundaryRadius,
  RING_HAZARD_GRACE_DEPTH,
  getPlayerCargoUsed,
  RARITY_META,
  RESOURCES,
  WEAPON_ARCHETYPES,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  ColonyFocus,
  EnemyShip,
  GameState,
  LootDrop,
  OwnerFactionId,
  Planet,
  PlayerFaction,
  PlayerId,
  ProbeEntity,
  ShipDisposition,
  SpaceMine,
  Station,
  WorldEvent,
} from '../core/types';
import {
  DEBRIS_SALVAGE_RADIUS,
  ESCORT_INTERACT_RADIUS,
} from '../sim/worldEvents';
import { createColonyFocusTexture } from './colonyIcons';
import { createFactionEmblemTexture } from './factionIcons';
import { createFogOverlayMaterial, createLoFiPlanetMaterial } from './shaders';
import {
  buildCourierGroup,
  buildDebrisFieldGroup,
  buildEnemyShipGroup,
  buildMineGroup,
  buildPlayerShipGroup,
  buildProbeGroup,
  buildStationGroup,
  disposeObjectTree,
  getLoadoutSignature,
} from './shipMesh';
import {
  createNebulaTexture,
  createPlanetTexture,
  createSoftGlowTexture,
  createStarFieldTexture,
} from './textures';

interface PlanetVisual {
  group: THREE.Group;
  disc: THREE.Mesh;
  material: THREE.ShaderMaterial;
  texture: THREE.CanvasTexture;
  orbitRing: THREE.LineLoop;
  turretRing: THREE.Group;
  turretArcs: THREE.Mesh[];
  relaySatellite: THREE.Group;
  extractRing: THREE.Mesh;
  factionBadge: THREE.Sprite;
  focusBadge: THREE.Sprite;
  spinSpeed: number;
  lastOwner: OwnerFactionId;
  lastFocus: ColonyFocus;
  lastAccentHex: number;
}

interface EventVisual {
  group: THREE.Group;
  kind: WorldEvent['kind'];
  phase: WorldEvent['phase'];
  beaconRing: THREE.LineLoop;
  beaconCore: THREE.Mesh | null;
  debrisGroup: THREE.Group | null;
  interactRing: THREE.LineLoop | null;
  interactFill: THREE.Mesh | null;
}

interface StationVisual {
  group: THREE.Group;
  meshGroup: THREE.Group;
  orbitRing: THREE.LineLoop;
  relaySatellite: THREE.Group;
}

interface PlayerVisual {
  root: THREE.Group;
  shipGroup: THREE.Group;
  loadoutSignature: string;
  prevShield: number;
  shieldFlash: number;
  trailTimer: number;
  badgeSprite: THREE.Sprite | null;
  cargoBadge: THREE.Sprite;
  callsign: string;
  factionColor: string;
}

interface EnemyVisual {
  root: THREE.Group;
  shipGroup: THREE.Group;
  hpBarGroup: THREE.Group;
  hpFill: THREE.Mesh;
  shieldFill: THREE.Mesh | null;
  aoeShieldGroup: THREE.Group | null;
  cargoBadge: THREE.Sprite;
  brokenPartIds: Set<string>;
  kind: EnemyShip['kind'];
  enemyClass: EnemyShip['enemyClass'];
  faction: OwnerFactionId;
  disposition: ShipDisposition;
  hasShieldBar: boolean;
  prevShield: number;
  shieldFlash: number;
}

interface LootVisual {
  group: THREE.Group;
  crate: THREE.Mesh;
  spinSpeed: number;
}

interface CourierVisual {
  group: THREE.Group;
}

interface Particle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
}

interface SonarRing {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxRadius: number;
}

const VIEW_HEIGHT = 1050;

function factionOwnerColor(owner: OwnerFactionId, playerAccentHex = 0xe8a863): number {
  if (owner === 'player') {
    return playerAccentHex;
  }
  if (owner === 'bandit') {
    return 0xd46b54;
  }
  return 0x6c748d;
}

function makeCircleLoopGeometry(radius: number, segments = 64): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, 0));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

function createCallsignBadge(callsign: string, color: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = '600 22px ui-sans-serif, system-ui, -apple-system, sans-serif';
  const text = callsign.slice(0, 14);
  const metrics = ctx.measureText(text);
  const pillW = Math.min(240, Math.max(88, metrics.width + 34));
  const pillH = 34;
  const px = (canvas.width - pillW) / 2;
  const py = (canvas.height - pillH) / 2;

  ctx.fillStyle = 'rgba(20, 23, 34, 0.78)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(px, py, pillW, pillH, 12);
  ctx.fill();
  ctx.stroke();

  // Faction dot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(px + 14, py + pillH / 2, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#f2e7d3';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, px + 24, py + pillH / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.92,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(96, 24, 1);
  return sprite;
}

function createCargoBadgeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  // Dark backing circle for high contrast in space
  ctx.fillStyle = 'rgba(20, 23, 34, 0.88)';
  ctx.beginPath();
  ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.fill();

  // Outer warm ring
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(32, 32, 22, 0, Math.PI * 2);
  ctx.stroke();

  // Crisp isometric cargo crate inside
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(32, 16);
  ctx.lineTo(45, 23.5);
  ctx.lineTo(45, 40.5);
  ctx.lineTo(32, 48);
  ctx.lineTo(19, 40.5);
  ctx.lineTo(19, 23.5);
  ctx.closePath();
  ctx.fill();

  // Crate seam lines
  ctx.strokeStyle = 'rgba(20, 23, 34, 0.9)';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(19, 23.5);
  ctx.lineTo(32, 31);
  ctx.lineTo(45, 23.5);
  ctx.moveTo(32, 31);
  ctx.lineTo(32, 48);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class SceneRenderer {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;

  private camX = 0;
  private camY = 0;
  private camInitialized = false;
  private shakeIntensity = 0;
  private animTime = 0;
  private dpr = 1;

  // Shared textures & geometries
  private glowAmberTex: THREE.CanvasTexture;
  private glowCreamTex: THREE.CanvasTexture;
  private starTex: THREE.CanvasTexture;
  private nebulaTex: THREE.CanvasTexture;
  private cargoBadgeTex: THREE.CanvasTexture;
  private factionEmblemTex: THREE.CanvasTexture | null = null;
  private factionEmblemKey = '';
  private colonyFocusTextures = new Map<ColonyFocus, THREE.CanvasTexture>();
  private particleGeo: THREE.CircleGeometry;
  private sonarGeo: THREE.RingGeometry;
  private projBodyGeo: THREE.PlaneGeometry;
  private projCoreGeo: THREE.PlaneGeometry;

  // Backdrop & guide layers
  private backdropGroup = new THREE.Group();
  private starLayerFar!: THREE.Points;
  private starLayerNear!: THREE.Points;
  private nebulaPlanes: { mesh: THREE.Mesh; baseX: number; baseY: number }[] = [];
  private ringGuidesGroup = new THREE.Group();
  private ringGuidesSeed = -1;
  private boundaryRing: THREE.LineLoop | null = null;
  private boundaryWorldRadius = 0;

  // Dynamic vector line groups
  private routesGroup = new THREE.Group();
  private relaysGroup = new THREE.Group();
  private tetherGroup = new THREE.Group();
  private eventLinesGroup = new THREE.Group();

  // Entity visual maps
  private planetVisuals = new Map<string, PlanetVisual>();
  private stationVisuals = new Map<string, StationVisual>();
  private eventVisuals = new Map<string, EventVisual>();
  private playerVisuals = new Map<PlayerId, PlayerVisual>();
  private enemyVisuals = new Map<string, EnemyVisual>();
  private mineVisuals = new Map<string, { group: THREE.Group; isFriendly: boolean }>();
  private probeVisuals = new Map<string, THREE.Group>();
  private courierVisuals = new Map<string, CourierVisual>();
  private lootVisuals = new Map<string, LootVisual>();
  private projectileMeshes: THREE.Group[] = [];

  // Target focus reticle
  private focusReticle: THREE.Group;

  // FX pools
  private particles: Particle[] = [];
  private sonarRings: SonarRing[] = [];
  private fxGroup = new THREE.Group();

  // Fog-of-war canvas
  private fogCanvas: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;
  private fogTexture: THREE.CanvasTexture;
  private fogMesh: THREE.Mesh;
  private fogMaterial: THREE.ShaderMaterial;
  private fogWorldSpan = 0;
  private fogSeed = -1;
  private revealedFogCount = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setClearColor(0x141722, 1);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-300, 300, 525, -525, 1, 500);
    this.camera.position.set(0, 0, 200);
    this.camera.lookAt(0, 0, 0);

    // Shared procedural textures & geometries
    this.glowAmberTex = createSoftGlowTexture('#e8a863');
    this.glowCreamTex = createSoftGlowTexture('#f2e7d3');
    this.starTex = createStarFieldTexture();
    this.nebulaTex = createNebulaTexture();
    this.cargoBadgeTex = createCargoBadgeTexture();

    this.particleGeo = new THREE.CircleGeometry(1, 10);
    this.sonarGeo = new THREE.RingGeometry(0.92, 1.0, 48);
    this.projBodyGeo = new THREE.PlaneGeometry(16, 3.4);
    this.projCoreGeo = new THREE.PlaneGeometry(11, 1.6);

    // Scene layer hierarchy
    this.scene.add(this.backdropGroup);
    this.scene.add(this.ringGuidesGroup);
    this.scene.add(this.routesGroup);
    this.scene.add(this.relaysGroup);
    this.scene.add(this.eventLinesGroup);
    this.scene.add(this.tetherGroup);
    this.scene.add(this.fxGroup);

    this.buildBackdrop();
    this.focusReticle = this.createFocusReticle();
    this.focusReticle.visible = false;
    this.scene.add(this.focusReticle);

    // Fog-of-war setup (z = 18)
    this.fogCanvas = document.createElement('canvas');
    this.fogCanvas.width = 512;
    this.fogCanvas.height = 512;
    this.fogCtx = this.fogCanvas.getContext('2d')!;
    this.fogTexture = new THREE.CanvasTexture(this.fogCanvas);
    this.fogTexture.minFilter = THREE.LinearFilter;
    this.fogTexture.magFilter = THREE.LinearFilter;
    this.fogMaterial = createFogOverlayMaterial(this.fogTexture);
    this.fogMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.fogMaterial);
    this.fogMesh.position.set(0, 0, 18);
    this.scene.add(this.fogMesh);

    this.resize();
  }

  private buildBackdrop(): void {
    const rng = new SeededRng(42077);

    // Warm dusk nebula patches at z = -40
    const nebulaGeo = new THREE.PlaneGeometry(2400, 2400);
    const gridOffsets: [number, number][] = [
      [-1800, -1800],
      [1200, -1500],
      [-1400, 1500],
      [1700, 1700],
      [0, 0],
    ];
    for (let i = 0; i < gridOffsets.length; i++) {
      const [bx, by] = gridOffsets[i];
      const mat = new THREE.MeshBasicMaterial({
        map: this.nebulaTex,
        transparent: true,
        opacity: i === 4 ? 0.65 : 0.5,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(nebulaGeo, mat);
      mesh.position.set(bx, by, -40);
      mesh.rotation.z = rng.range(0, Math.PI * 2);
      this.backdropGroup.add(mesh);
      this.nebulaPlanes.push({ mesh, baseX: bx, baseY: by });
    }

    // Two-layer warm lo-fi parallax starfield
    const warmPalette = [
      new THREE.Color('#f2e7d3'),
      new THREE.Color('#e8a863'),
      new THREE.Color('#f0c987'),
      new THREE.Color('#d9927c'),
      new THREE.Color('#9cb4c4'),
    ];

    const makeStars = (count: number, spread: number, z: number, pointSize: number, opacity: number) => {
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = rng.range(-spread, spread);
        positions[i * 3 + 1] = rng.range(-spread, spread);
        positions[i * 3 + 2] = 0;
        const c = rng.pick(warmPalette);
        const dim = rng.range(0.55, 1.0);
        colors[i * 3] = c.r * dim;
        colors[i * 3 + 1] = c.g * dim;
        colors[i * 3 + 2] = c.b * dim;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const mat = new THREE.PointsMaterial({
        map: this.starTex,
        size: pointSize * this.dpr,
        sizeAttenuation: false,
        vertexColors: true,
        transparent: true,
        opacity,
        depthWrite: false,
      });
      const pts = new THREE.Points(geo, mat);
      pts.position.z = z;
      this.backdropGroup.add(pts);
      return pts;
    };

    this.starLayerFar = makeStars(850, 5600, -43, 4.0, 0.72);
    this.starLayerNear = makeStars(450, 5200, -39, 6.2, 0.88);
  }

  private createFocusReticle(): THREE.Group {
    const group = new THREE.Group();
    group.position.z = 6;
    const armLen = 9;
    const r = 24;
    const mat = new THREE.LineBasicMaterial({
      color: 0xe8a863,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const cx = Math.cos(angle) * r;
      const cy = Math.sin(angle) * r;
      const tx = -Math.sin(angle);
      const ty = Math.cos(angle);
      const nx = -Math.cos(angle);
      const ny = -Math.sin(angle);
      const pts = [
        new THREE.Vector3(cx + tx * armLen * 0.5, cy + ty * armLen * 0.5, 0),
        new THREE.Vector3(cx, cy, 0),
        new THREE.Vector3(cx + nx * armLen * 0.55, cy + ny * armLen * 0.55, 0),
      ];
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
      group.add(line);
    }
    return group;
  }

  resize(): void {
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(width, height, false);

    const aspect = width / height;
    const halfH = VIEW_HEIGHT * 0.5;
    const halfW = halfH * aspect;

    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const ndcX = ((clientX - rect.left) / w) * 2 - 1;
    const ndcY = -((clientY - rect.top) / h) * 2 + 1;

    const worldX =
      this.camera.position.x +
      this.camera.left +
      ((ndcX + 1) * 0.5) * (this.camera.right - this.camera.left);
    const worldY =
      this.camera.position.y +
      this.camera.bottom +
      ((ndcY + 1) * 0.5) * (this.camera.top - this.camera.bottom);

    return { x: worldX, y: worldY };
  }

  worldToScreen(worldX: number, worldY: number): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const spanX = Math.max(1, this.camera.right - this.camera.left);
    const spanY = Math.max(1, this.camera.top - this.camera.bottom);
    const u = (worldX - (this.camera.position.x + this.camera.left)) / spanX;
    const v = (worldY - (this.camera.position.y + this.camera.bottom)) / spanY;
    return {
      x: u * w,
      y: (1 - v) * h,
    };
  }

  triggerHitShake(intensity = 10): void {
    this.shakeIntensity = Math.min(28, Math.max(this.shakeIntensity, intensity));
  }

  spawnBurst(x: number, y: number, colorHex: number, count = 12): void {
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + Math.random() * 0.45;
      const speed = 55 + Math.random() * 145;
      const maxLife = 0.28 + Math.random() * 0.34;
      const startScale = 2.4 + Math.random() * 3.2;

      const mat = new THREE.MeshBasicMaterial({
        color: i % 4 === 0 ? 0xf2e7d3 : colorHex,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.position.set(x, y, 10.2);
      mesh.scale.setScalar(startScale);
      this.fxGroup.add(mesh);

      this.particles.push({
        mesh,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: maxLife,
        maxLife,
        startScale,
        endScale: 0.2,
      });
    }
  }

  spawnSonarRing(x: number, y: number, maxRadius: number, colorHex: number): void {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.sonarGeo, mat);
    mesh.position.set(x, y, 10.4);
    mesh.scale.setScalar(12);
    this.fxGroup.add(mesh);

    this.sonarRings.push({
      mesh,
      life: 0.85,
      maxLife: 0.85,
      maxRadius: Math.max(40, maxRadius),
    });
  }

  private spawnTrailParticle(x: number, y: number, vx: number, vy: number, colorHex: number, boosting: boolean): void {
    const maxLife = boosting ? 0.34 : 0.22;
    const startScale = boosting ? 4.2 : 2.6;
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: boosting ? 0.65 : 0.45,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.particleGeo, mat);
    mesh.position.set(x, y, 4.6);
    mesh.scale.setScalar(startScale);
    this.fxGroup.add(mesh);

    this.particles.push({
      mesh,
      vx,
      vy,
      life: maxLife,
      maxLife,
      startScale,
      endScale: 0.4,
    });
  }

  private ensureFrontierGuides(state: GameState): void {
    if (this.ringGuidesSeed !== state.seed) {
      this.ringGuidesSeed = state.seed;
      while (this.ringGuidesGroup.children.length > 0) {
        const child = this.ringGuidesGroup.children[0];
        this.ringGuidesGroup.remove(child);
        disposeObjectTree(child);
      }

      for (let b = 1; b <= 3; b++) {
        const radius = getRingBoundaryRadius(b, state.worldRadius);
        const mk = (r: number, dash: number, gap: number, role: string) => {
          const mat = new THREE.LineDashedMaterial({
            color: 0x3b445e, dashSize: dash, gapSize: gap, transparent: true, opacity: 0.4, depthWrite: false,
          });
          const loop = new THREE.LineLoop(makeCircleLoopGeometry(r, 160), mat);
          loop.userData = { boundary: b, role };
          loop.computeLineDistances();
          loop.position.z = -20;
          this.ringGuidesGroup.add(loop);
        };
        mk(radius, 32, 26, 'edge');
        mk(radius + RING_HAZARD_GRACE_DEPTH, 14, 22, 'outer');
        const band = new THREE.Mesh(
          new THREE.RingGeometry(radius, radius + RING_HAZARD_GRACE_DEPTH, 160),
          new THREE.MeshBasicMaterial({ color: 0xf0957f, transparent: true, opacity: 0.1, depthWrite: false, side: THREE.DoubleSide }),
        );
        band.userData = { boundary: b, role: 'band' };
        band.position.z = -22;
        this.ringGuidesGroup.add(band);
        const tickPts: number[] = [];
        for (let i = 0; i < 48; i++) {
          const ang = (i / 48) * Math.PI * 2;
          const c = Math.cos(ang), sn = Math.sin(ang);
          tickPts.push(c * (radius - 36), sn * (radius - 36), 0, c * (radius + 36), sn * (radius + 36), 0);
        }
        const tg = new THREE.BufferGeometry();
        tg.setAttribute('position', new THREE.Float32BufferAttribute(tickPts, 3));
        const ticks = new THREE.LineSegments(
          tg,
          new THREE.LineBasicMaterial({ color: 0xf0957f, transparent: true, opacity: 0.5, depthWrite: false }),
        );
        ticks.userData = { boundary: b, role: 'ticks' };
        ticks.position.z = -19;
        this.ringGuidesGroup.add(ticks);
      }
    }

    const maxSafeRing = getMaxSafeRing(state.unlockedTechs);
    const pulse = 0.5 + 0.5 * Math.sin(state.elapsed * 3);
    for (const child of this.ringGuidesGroup.children) {
      const b = (child.userData?.boundary as number | undefined) ?? 1;
      const role = child.userData?.role as string;
      const locked = b >= maxSafeRing;
      const obj = child as THREE.Mesh | THREE.Line;
      const mat = obj.material as THREE.Material & { color: THREE.Color; opacity: number };
      if (role === 'edge') {
        mat.color.setHex(locked ? 0xf0957f : 0x3b445e);
        mat.opacity = locked ? 0.75 + 0.2 * pulse : 0.4;
      } else if (role === 'outer') {
        child.visible = locked;
        mat.color.setHex(0xd46b54);
        mat.opacity = 0.45;
      } else if (role === 'band' || role === 'ticks') {
        child.visible = locked;
        mat.opacity = role === 'band' ? 0.07 + 0.09 * pulse : 0.35 + 0.25 * pulse;
      }
    }

    if (!this.boundaryRing || Math.abs(this.boundaryWorldRadius - state.worldRadius) > 1) {
      if (this.boundaryRing) {
        this.scene.remove(this.boundaryRing);
        disposeObjectTree(this.boundaryRing);
      }
      this.boundaryWorldRadius = state.worldRadius;
      const geo = makeCircleLoopGeometry(state.worldRadius, 160);
      const mat = new THREE.LineDashedMaterial({
        color: 0xd46b54,
        dashSize: 44,
        gapSize: 30,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      });
      this.boundaryRing = new THREE.LineLoop(geo, mat);
      this.boundaryRing.computeLineDistances();
      this.boundaryRing.position.z = -20;
      this.scene.add(this.boundaryRing);
    }
  }

  private ensureFactionEmblemTex(faction: PlayerFaction): THREE.CanvasTexture {
    const key = `${faction.iconId}:${faction.color}`;
    if (!this.factionEmblemTex || this.factionEmblemKey !== key) {
      this.factionEmblemTex?.dispose();
      this.factionEmblemTex = createFactionEmblemTexture(faction.iconId, faction.color);
      this.factionEmblemKey = key;
      for (const vis of this.planetVisuals.values()) {
        vis.factionBadge.material.map = this.factionEmblemTex;
        vis.factionBadge.material.needsUpdate = true;
      }
    }
    return this.factionEmblemTex;
  }

  private ensureColonyFocusTex(focus: ColonyFocus): THREE.CanvasTexture {
    let tex = this.colonyFocusTextures.get(focus);
    if (!tex) {
      tex = createColonyFocusTexture(focus);
      this.colonyFocusTextures.set(focus, tex);
    }
    return tex;
  }

  private createPlanetVisual(
    planet: Planet,
    seed: number,
    playerFaction: PlayerFaction,
  ): PlanetVisual {
    const group = new THREE.Group();
    group.position.set(planet.x, planet.y, -5);

    const palette = BIOME_PALETTES[planet.biome];
    const planetSeed =
      (seed * 31 + planet.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0)) >>> 0;
    const texture = createPlanetTexture(planet.biome, planetSeed);
    const material = createLoFiPlanetMaterial(
      texture,
      palette.halo,
      planet.discovered,
      planet.probed,
    );

    const disc = new THREE.Mesh(new THREE.CircleGeometry(planet.radius, 48), material);
    group.add(disc);

    // Subtle atmospheric glow behind planet
    const haloMat = new THREE.SpriteMaterial({
      map: this.glowAmberTex,
      color: palette.halo,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const haloSprite = new THREE.Sprite(haloMat);
    const haloSize = planet.radius * 2.9;
    haloSprite.scale.set(haloSize, haloSize, 1);
    haloSprite.position.z = -0.3;
    group.add(haloSprite);

    // Orbit ring halo
    const ownerColor = factionOwnerColor(planet.owner, playerFaction.accentHex);
    const orbitMat = new THREE.LineBasicMaterial({
      color: ownerColor,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const orbitRing = new THREE.LineLoop(
      makeCircleLoopGeometry(planet.orbitRadius, 72),
      orbitMat,
    );
    orbitRing.position.z = -0.2;
    group.add(orbitRing);

    // Defense turret ring (4 curved defense arcs around planet)
    const turretRing = new THREE.Group();
    turretRing.position.z = 0.2;
    const turretArcs: THREE.Mesh[] = [];
    for (let i = 0; i < 4; i++) {
      const startAngle = (i * Math.PI) / 2 + 0.14;
      const arcGeo = new THREE.RingGeometry(
        planet.radius + 7,
        planet.radius + 10.5,
        12,
        1,
        startAngle,
        Math.PI / 2 - 0.28,
      );
      const arcMat = new THREE.MeshBasicMaterial({
        color: 0xd46b54,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const arc = new THREE.Mesh(arcGeo, arcMat);
      turretRing.add(arc);
      turretArcs.push(arc);
    }
    turretRing.visible = false;
    group.add(turretRing);

    // Relay beacon satellite
    const relaySatellite = new THREE.Group();
    relaySatellite.position.z = 0.35;
    const satMesh = new THREE.Mesh(
      new THREE.OctahedronGeometry(4.2, 0),
      new THREE.MeshBasicMaterial({ color: 0x88b7c4 }),
    );
    satMesh.position.set(planet.radius + 18, 0, 0);
    relaySatellite.add(satMesh);
    const satGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowCreamTex,
        color: 0x88b7c4,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
      }),
    );
    satGlow.scale.set(18, 18, 1);
    satGlow.position.copy(satMesh.position);
    relaySatellite.add(satGlow);
    relaySatellite.visible = false;
    group.add(relaySatellite);

    // Pulsing extraction/deposit ring (shown while player streams cargo over time)
    const extractRing = new THREE.Mesh(
      new THREE.RingGeometry(planet.radius + 5, planet.radius + 8, 48),
      new THREE.MeshBasicMaterial({
        color: 0x7ea88e,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    extractRing.position.z = 0.25;
    extractRing.visible = false;
    group.add(extractRing);

    // Custom player faction emblem sprite displayed on/near colonized planets
    const emblemTex = this.ensureFactionEmblemTex(playerFaction);
    const factionBadge = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: emblemTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.96,
      }),
    );
    const badgeSize = Math.max(26, planet.radius * 0.62);
    factionBadge.scale.set(badgeSize, badgeSize, 1);
    factionBadge.position.set(planet.radius * 0.7, planet.radius * 0.7, 0.75);
    factionBadge.visible = planet.discovered && planet.owner === 'player';
    group.add(factionBadge);

    // Colony specialization icon sprite (Harvesting / Refining / Science / Manufacturing) on lower-right rim
    const focusTex = this.ensureColonyFocusTex(planet.focus);
    const focusBadge = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: focusTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.96,
      }),
    );
    const focusSize = Math.max(24, planet.radius * 0.56);
    focusBadge.scale.set(focusSize, focusSize, 1);
    focusBadge.position.set(planet.radius * 0.72, -planet.radius * 0.72, 0.8);
    focusBadge.visible = planet.discovered && planet.owner === 'player';
    group.add(focusBadge);

    this.scene.add(group);

    return {
      group,
      disc,
      material,
      texture,
      orbitRing,
      turretRing,
      turretArcs,
      relaySatellite,
      extractRing,
      factionBadge,
      focusBadge,
      spinSpeed: 0.045 + (planetSeed % 17) * 0.004,
      lastOwner: planet.owner,
      lastFocus: planet.focus,
      lastAccentHex: playerFaction.accentHex,
    };
  }

  private syncPlanets(state: GameState, dt: number): void {
    const activeIds = new Set<string>();
    const playerFaction = state.playerFaction;
    this.ensureFactionEmblemTex(playerFaction);

    const extractingIds = new Set<string>();
    const depositingIds = new Set<string>();
    for (const pl of Object.values(state.players)) {
      if (!pl.alive) continue;
      if (pl.extractingPlanetId) {
        extractingIds.add(pl.extractingPlanetId);
      }
      if (pl.depositingPlanetId) {
        depositingIds.add(pl.depositingPlanetId);
      }
    }

    for (const planet of state.planets) {
      activeIds.add(planet.id);
      let vis = this.planetVisuals.get(planet.id);
      if (!vis) {
        vis = this.createPlanetVisual(planet, state.seed, playerFaction);
        this.planetVisuals.set(planet.id, vis);
      }

      vis.group.position.set(planet.x, planet.y, -5);
      vis.material.uniforms.uDiscovered.value = planet.discovered ? 1.0 : 0.0;
      vis.material.uniforms.uProbed.value = planet.probed ? 1.0 : 0.0;
      vis.material.uniforms.uSpin.value += dt * vis.spinSpeed;
      vis.material.uniforms.uTime.value = this.animTime;

      // Update orbit ring owner tint
      const orbitMat = vis.orbitRing.material as THREE.LineBasicMaterial;
      if (
        vis.lastOwner !== planet.owner ||
        vis.lastAccentHex !== playerFaction.accentHex
      ) {
        vis.lastOwner = planet.owner;
        vis.lastAccentHex = playerFaction.accentHex;
        orbitMat.color.setHex(
          factionOwnerColor(planet.owner, playerFaction.accentHex),
        );
      }
      orbitMat.opacity = !planet.discovered
        ? 0.16
        : planet.owner === 'neutral'
          ? 0.36
          : 0.65;

      // Show custom player faction icon & colony role icon on colonized planets
      const showColonyBadges = planet.discovered && planet.owner === 'player';
      vis.factionBadge.visible = showColonyBadges;
      vis.focusBadge.visible = showColonyBadges;
      if (vis.lastFocus !== planet.focus) {
        vis.lastFocus = planet.focus;
        const fMat = vis.focusBadge.material as THREE.SpriteMaterial;
        fMat.map = this.ensureColonyFocusTex(planet.focus);
        fMat.needsUpdate = true;
      }

      // Defense turret ring when Raider Holdout or friendly defenseHp > 0
      const isBanditDefense =
        planet.discovered && planet.defenseHp > 0 && planet.owner === 'bandit';
      const isFriendlyDefense =
        planet.discovered &&
        planet.defenseHp > 0 &&
        planet.owner === 'player' &&
        (planet.defenseLevel ?? 0) > 0;
      vis.turretRing.visible = isBanditDefense || isFriendlyDefense;
      if (isFriendlyDefense) {
        vis.turretRing.rotation.z += dt * 0.55;
        const ratio = Math.max(
          0,
          Math.min(1, planet.defenseHp / Math.max(1, planet.maxDefenseHp)),
        );
        const maxArcs = Math.min(4, Math.max(1, planet.defenseLevel));
        const activeArcs = Math.ceil(ratio * maxArcs);
        vis.turretArcs.forEach((arc, i) => {
          arc.visible = i < activeArcs;
          (arc.material as THREE.MeshBasicMaterial).color.setHex(
            playerFaction.accentHex,
          );
        });
      } else if (isBanditDefense) {
        vis.turretRing.rotation.z -= dt * 0.65;
        const ratio = Math.max(
          0,
          Math.min(1, planet.defenseHp / Math.max(1, planet.maxDefenseHp)),
        );
        const activeArcs = Math.ceil(ratio * 4);
        vis.turretArcs.forEach((arc, i) => {
          arc.visible = i < activeArcs;
          (arc.material as THREE.MeshBasicMaterial).color.setHex(0xd46b54);
        });
      }

      // Relay satellite orbiting
      vis.relaySatellite.visible = planet.discovered && planet.hasRelay;
      if (vis.relaySatellite.visible) {
        vis.relaySatellite.rotation.z += dt * 1.1;
      }

      // Pulsing extraction/deposit ring when a player is streaming cargo over time
      const isExtracting = extractingIds.has(planet.id);
      const isDepositing = depositingIds.has(planet.id);
      vis.extractRing.visible = isExtracting || isDepositing;
      if (vis.extractRing.visible) {
        const ringMat = vis.extractRing.material as THREE.MeshBasicMaterial;
        ringMat.color.setHex(isDepositing ? 0xe8a863 : 0x7ea88e);
        const pulse = 1 + 0.06 * Math.sin(this.animTime * 6.5);
        vis.extractRing.scale.set(pulse, pulse, 1);
      }
    }

    for (const [id, vis] of this.planetVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        disposeObjectTree(vis.group);
        vis.texture.dispose();
        this.planetVisuals.delete(id);
      }
    }
  }

  private createStationVisual(station: Station): StationVisual {
    const group = new THREE.Group();
    group.position.set(station.x, station.y, -5);

    const meshGroup = buildStationGroup(station);
    group.add(meshGroup);

    const glowMat = new THREE.SpriteMaterial({
      map: this.glowAmberTex,
      color: station.isBlackMarket ? 0xd46b54 : 0xe8a863,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    const glow = new THREE.Sprite(glowMat);
    const gSize = station.radius * 3.2;
    glow.scale.set(gSize, gSize, 1);
    glow.position.z = -0.25;
    group.add(glow);

    const orbitRing = new THREE.LineLoop(
      makeCircleLoopGeometry(station.orbitRadius, 64),
      new THREE.LineBasicMaterial({
        color: station.isBlackMarket ? 0xd46b54 : 0xe8a863,
        transparent: true,
        opacity: 0.36,
        depthWrite: false,
      })
    );
    orbitRing.position.z = -0.2;
    group.add(orbitRing);

    const relaySatellite = new THREE.Group();
    const satDot = new THREE.Mesh(
      new THREE.OctahedronGeometry(4, 0),
      new THREE.MeshBasicMaterial({ color: 0x88b7c4 })
    );
    satDot.position.set(station.radius + 16, 0, 0.3);
    relaySatellite.add(satDot);
    relaySatellite.visible = false;
    group.add(relaySatellite);

    this.scene.add(group);
    return { group, meshGroup, orbitRing, relaySatellite };
  }

  private syncStations(state: GameState, dt: number): void {
    const activeIds = new Set<string>();
    for (const station of state.stations) {
      activeIds.add(station.id);
      let vis = this.stationVisuals.get(station.id);
      if (!vis) {
        vis = this.createStationVisual(station);
        this.stationVisuals.set(station.id, vis);
      }
      vis.group.position.set(station.x, station.y, -5);
      vis.group.visible = true;

      const outerRing = vis.meshGroup.userData.outerRing as THREE.Object3D | undefined;
      const innerHub = vis.meshGroup.userData.innerHub as THREE.Object3D | undefined;
      if (outerRing) outerRing.rotation.z += dt * 0.28;
      if (innerHub) innerHub.rotation.z -= dt * 0.16;

      (vis.orbitRing.material as THREE.LineBasicMaterial).opacity = station.discovered ? 0.44 : 0.16;
      vis.relaySatellite.visible = station.discovered && station.hasRelay;
      if (vis.relaySatellite.visible) {
        vis.relaySatellite.rotation.z += dt * 1.1;
      }
    }

    for (const [id, vis] of this.stationVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        disposeObjectTree(vis.group);
        this.stationVisuals.delete(id);
      }
    }
  }

  private syncRoutesAndRelays(state: GameState): void {
    // Clear dynamic line groups
    while (this.routesGroup.children.length > 0) {
      const child = this.routesGroup.children[0];
      this.routesGroup.remove(child);
      disposeObjectTree(child);
    }
    while (this.relaysGroup.children.length > 0) {
      const child = this.relaysGroup.children[0];
      this.relaysGroup.remove(child);
      disposeObjectTree(child);
    }

    const locById = new Map<string, { x: number; y: number }>();
    for (const p of state.planets) locById.set(p.id, p);
    for (const s of state.stations) locById.set(s.id, s);

    // Active trade routes at z = -20
    for (const route of state.routes) {
      const fromP = locById.get(route.fromPlanetId);
      const toP = locById.get(route.toPlanetId);
      if (!fromP || !toP) continue;

      const color = route.disrupted ? 0xd46b54 : 0xe8a863;
      const opacity = route.disrupted
        ? 0.45 + 0.35 * Math.abs(Math.sin(this.animTime * 5.2))
        : route.active
        ? 0.62
        : 0.25;

      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(fromP.x, fromP.y, -20),
        new THREE.Vector3(toP.x, toP.y, -20),
      ]);
      const mat = new THREE.LineDashedMaterial({
        color,
        dashSize: route.disrupted ? 18 : 26,
        gapSize: route.disrupted ? 16 : 14,
        transparent: true,
        opacity,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      this.routesGroup.add(line);
    }

    // Subspace Relay link lines between discovered relay nodes at z = -20
    const relayNodes: { x: number; y: number }[] = [];
    for (const p of state.planets) {
      if (p.discovered && p.hasRelay) relayNodes.push({ x: p.x, y: p.y });
    }
    for (const s of state.stations) {
      if (s.discovered && s.hasRelay) relayNodes.push({ x: s.x, y: s.y });
    }

    if (relayNodes.length >= 2) {
      const drawnPairs = new Set<string>();
      for (let i = 0; i < relayNodes.length; i++) {
        // Connect each relay node to up to 2 nearest relay nodes for a clean subspace web
        const sorted = relayNodes
          .map((n, j) => ({
            j,
            d: Math.hypot(n.x - relayNodes[i].x, n.y - relayNodes[i].y),
          }))
          .filter((item) => item.j !== i)
          .sort((a, b) => a.d - b.d)
          .slice(0, 2);

        for (const nb of sorted) {
          const a = Math.min(i, nb.j);
          const b = Math.max(i, nb.j);
          const key = `${a}-${b}`;
          if (drawnPairs.has(key)) continue;
          drawnPairs.add(key);

          const geo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(relayNodes[a].x, relayNodes[a].y, -20),
            new THREE.Vector3(relayNodes[b].x, relayNodes[b].y, -20),
          ]);
          const mat = new THREE.LineDashedMaterial({
            color: 0x88b7c4,
            dashSize: 12,
            gapSize: 18,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
          });
          const line = new THREE.Line(geo, mat);
          line.computeLineDistances();
          this.relaysGroup.add(line);
        }
      }
    }
  }

  private syncTethersProbesCouriersLoot(state: GameState, dt: number): void {
    while (this.tetherGroup.children.length > 0) {
      const child = this.tetherGroup.children[0];
      this.tetherGroup.remove(child);
      disposeObjectTree(child);
    }

    const planetById = new Map<string, Planet>();
    const locById = new Map<string, { x: number; y: number }>();
    for (const p of state.planets) {
      planetById.set(p.id, p);
      locById.set(p.id, p);
    }
    for (const s of state.stations) {
      locById.set(s.id, s);
    }

    // 1. Over-time extraction, deposit, and station-sell cargo beams
    for (const player of Object.values(state.players)) {
      if (!player.alive) continue;

      if (player.extractingPlanetId) {
        const planet = planetById.get(player.extractingPlanetId);
        if (planet) {
          const beamPts = [
            new THREE.Vector3(planet.x, planet.y, 1.5),
            new THREE.Vector3(player.x, player.y, 1.5),
          ];
          const beamLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(beamPts),
            new THREE.LineBasicMaterial({
              color: 0x7ea88e,
              transparent: true,
              opacity: 0.72,
              depthWrite: false,
            }),
          );
          this.tetherGroup.add(beamLine);

          // 3 glowing cargo packets flowing from planet -> ship along the beam
          for (let i = 0; i < 3; i++) {
            const t = (this.animTime * 0.95 + i / 3) % 1;
            const px = planet.x + (player.x - planet.x) * t;
            const py = planet.y + (player.y - planet.y) * t;
            const packet = new THREE.Sprite(
              new THREE.SpriteMaterial({
                map: this.glowAmberTex,
                color: 0xf6d89c,
                transparent: true,
                opacity: 0.92,
                depthWrite: false,
              }),
            );
            packet.scale.set(14, 14, 1);
            packet.position.set(px, py, 2.1);
            this.tetherGroup.add(packet);
          }
        }
      }

      if (player.depositingPlanetId) {
        const planet = planetById.get(player.depositingPlanetId);
        if (planet) {
          const beamPts = [
            new THREE.Vector3(player.x, player.y, 1.5),
            new THREE.Vector3(planet.x, planet.y, 1.5),
          ];
          const beamLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(beamPts),
            new THREE.LineBasicMaterial({
              color: 0xe8a863,
              transparent: true,
              opacity: 0.74,
              depthWrite: false,
            }),
          );
          this.tetherGroup.add(beamLine);

          // 3 glowing cargo packets flowing from ship -> planet along the beam
          for (let i = 0; i < 3; i++) {
            const t = (this.animTime * 1.05 + i / 3) % 1;
            const px = player.x + (planet.x - player.x) * t;
            const py = player.y + (planet.y - player.y) * t;
            const packet = new THREE.Sprite(
              new THREE.SpriteMaterial({
                map: this.glowAmberTex,
                color: 0xe8a863,
                transparent: true,
                opacity: 0.95,
                depthWrite: false,
              }),
            );
            packet.scale.set(14, 14, 1);
            packet.position.set(px, py, 2.1);
            this.tetherGroup.add(packet);
          }
        }
      }

      if (player.sellingStationId) {
        const station = locById.get(player.sellingStationId);
        if (station) {
          const beamPts = [
            new THREE.Vector3(player.x, player.y, 1.5),
            new THREE.Vector3(station.x, station.y, 1.5),
          ];
          const beamLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(beamPts),
            new THREE.LineBasicMaterial({
              color: 0xf0c987,
              transparent: true,
              opacity: 0.78,
              depthWrite: false,
            }),
          );
          this.tetherGroup.add(beamLine);

          // 3 warm gold cargo packets flowing from ship -> station along the beam
          for (let i = 0; i < 3; i++) {
            const t = (this.animTime * 1.1 + i / 3) % 1;
            const px = player.x + (station.x - player.x) * t;
            const py = player.y + (station.y - player.y) * t;
            const packet = new THREE.Sprite(
              new THREE.SpriteMaterial({
                map: this.glowCreamTex,
                color: 0xf6d89c,
                transparent: true,
                opacity: 0.95,
                depthWrite: false,
              }),
            );
            packet.scale.set(14, 14, 1);
            packet.position.set(px, py, 2.1);
            this.tetherGroup.add(packet);
          }
        }
      }
    }

    // 2. Probes arcing down at z = 0
    const activeProbes = new Set<string>();
    for (const probe of state.probes) {
      activeProbes.add(probe.id);
      let grp = this.probeVisuals.get(probe.id);
      if (!grp) {
        grp = buildProbeGroup();
        this.scene.add(grp);
        this.probeVisuals.set(probe.id, grp);
      }
      this.updateProbeVisual(grp, probe, planetById.get(probe.targetPlanetId));
    }
    for (const [id, grp] of this.probeVisuals.entries()) {
      if (!activeProbes.has(id)) {
        this.scene.remove(grp);
        disposeObjectTree(grp);
        this.probeVisuals.delete(id);
      }
    }

    // 3. Couriers gliding along routes at z = 0
    const activeCouriers = new Set<string>();
    for (const route of state.routes) {
      if (!route.active) continue;
      const fromP = locById.get(route.fromPlanetId);
      const toP = locById.get(route.toPlanetId);
      if (!fromP || !toP) continue;

      activeCouriers.add(route.id);
      let cVis = this.courierVisuals.get(route.id);
      if (!cVis) {
        const group = buildCourierGroup();
        this.scene.add(group);
        cVis = { group };
        this.courierVisuals.set(route.id, cVis);
      }

      const cx = fromP.x + (toP.x - fromP.x) * route.courierProgress;
      const cy = fromP.y + (toP.y - fromP.y) * route.courierProgress;
      const dx = (toP.x - fromP.x) * route.courierDirection;
      const dy = (toP.y - fromP.y) * route.courierDirection;

      cVis.group.position.set(cx, cy, 0.4);
      cVis.group.rotation.z = Math.atan2(dy, dx);
      cVis.group.visible = !route.disrupted || Math.sin(this.animTime * 10) > 0;
    }
    for (const [id, cVis] of this.courierVisuals.entries()) {
      if (!activeCouriers.has(id)) {
        this.scene.remove(cVis.group);
        disposeObjectTree(cVis.group);
        this.courierVisuals.delete(id);
      }
    }

    // 4. Loot Drops at z = 0
    const activeLoot = new Set<string>();
    for (const drop of state.lootDrops) {
      activeLoot.add(drop.id);
      let lVis = this.lootVisuals.get(drop.id);
      if (!lVis) {
        lVis = this.createLootVisual(drop);
        this.lootVisuals.set(drop.id, lVis);
      }
      lVis.group.position.set(drop.x, drop.y, 0.3);
      lVis.crate.rotation.z += dt * lVis.spinSpeed;
      const bob = 1 + 0.1 * Math.sin(this.animTime * 4 + drop.x * 0.05);
      lVis.crate.scale.setScalar(bob);
    }
    for (const [id, lVis] of this.lootVisuals.entries()) {
      if (!activeLoot.has(id)) {
        this.scene.remove(lVis.group);
        disposeObjectTree(lVis.group);
        this.lootVisuals.delete(id);
      }
    }
  }

  private updateProbeVisual(grp: THREE.Group, probe: ProbeEntity, target?: Planet): void {
    const arcScale = 1.0 - probe.progress * 0.45;
    grp.position.set(probe.x, probe.y, 0.6);
    grp.scale.setScalar(Math.max(0.4, arcScale));
    if (target) {
      grp.rotation.z = Math.atan2(target.y - probe.startY, target.x - probe.startX);
    }
  }

  private createLootVisual(drop: LootDrop): LootVisual {
    const group = new THREE.Group();
    let hexStr = '#e8a863';
    if (drop.part) {
      hexStr = RARITY_META[drop.part.rarity].color;
    } else if (drop.resource) {
      hexStr = RESOURCES[drop.resource.id].color;
    }
    const color = new THREE.Color(hexStr);

    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowCreamTex,
        color,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      })
    );
    glow.scale.set(24, 24, 1);
    glow.position.z = -0.1;
    group.add(glow);

    const crate = new THREE.Mesh(
      new THREE.OctahedronGeometry(6.2, 0),
      new THREE.MeshBasicMaterial({ color })
    );
    const rim = new THREE.Mesh(
      new THREE.RingGeometry(6.6, 8.2, 4),
      new THREE.MeshBasicMaterial({
        color: 0xf2e7d3,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
      })
    );
    crate.add(rim);
    group.add(crate);

    this.scene.add(group);
    return { group, crate, spinSpeed: 2.1 };
  }

  private createEnemyHpBar(
    width: number,
    hasShield: boolean
  ): { group: THREE.Group; hpFill: THREE.Mesh; shieldFill: THREE.Mesh | null } {
    const group = new THREE.Group();
    const hpHeight = 6;
    const shieldHeight = 4;
    const gap = 2;
    const pad = 1.5;

    const innerHeight = hasShield ? hpHeight + gap + shieldHeight : hpHeight;
    const frameHeight = innerHeight + pad * 2;
    const frameCenterY = hasShield ? (gap + shieldHeight) * 0.5 : 0;

    const bg = new THREE.Mesh(
      new THREE.PlaneGeometry(width + pad * 2, frameHeight),
      new THREE.MeshBasicMaterial({
        color: 0x0c0f18,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      })
    );
    bg.position.set(0, frameCenterY, 0);
    bg.renderOrder = 20;
    group.add(bg);

    const hpGeo = new THREE.PlaneGeometry(width, hpHeight);
    // Shift geometry so scaling X shrinks from left edge cleanly
    hpGeo.translate(width / 2, 0, 0);
    const hpFill = new THREE.Mesh(
      hpGeo,
      new THREE.MeshBasicMaterial({
        color: 0xe86b52,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      })
    );
    hpFill.position.set(-width / 2, 0, 0.15);
    hpFill.renderOrder = 21;
    group.add(hpFill);

    let shieldFill: THREE.Mesh | null = null;
    if (hasShield) {
      const shieldY = hpHeight * 0.5 + gap + shieldHeight * 0.5;
      const shieldGeo = new THREE.PlaneGeometry(width, shieldHeight);
      shieldGeo.translate(width / 2, 0, 0);
      shieldFill = new THREE.Mesh(
        shieldGeo,
        new THREE.MeshBasicMaterial({
          color: 0x9be2f5,
          transparent: true,
          opacity: 1,
          depthWrite: false,
        })
      );
      shieldFill.position.set(-width / 2, shieldY, 0.15);
      shieldFill.renderOrder = 21;
      group.add(shieldFill);
    }

    return { group, hpFill, shieldFill };
  }

  private syncMines(state: GameState, dt: number): void {
    const activeIds = new Set<string>();

    for (const mine of state.mines as SpaceMine[]) {
      activeIds.add(mine.id);
      const isFriendly = mine.owner === 'player';
      let vis = this.mineVisuals.get(mine.id);

      if (!vis || vis.isFriendly !== isFriendly) {
        if (vis) {
          this.scene.remove(vis.group);
          disposeObjectTree(vis.group);
        }
        const group = buildMineGroup(mine, isFriendly);
        this.scene.add(group);
        vis = { group, isFriendly };
        this.mineVisuals.set(mine.id, vis);
      }

      vis.group.position.set(mine.x, mine.y, 4.2);
      const bodyGroup = vis.group.userData.bodyGroup as THREE.Object3D | undefined;
      if (bodyGroup) {
        bodyGroup.rotation.z += dt * 0.55;
      } else {
        vis.group.rotation.z += dt * 0.55;
      }

      const coreMesh = vis.group.userData.coreMesh as THREE.Mesh | undefined;
      const blastWarning = vis.group.userData.blastWarning as THREE.Mesh | undefined;
      const fuseRing = vis.group.userData.fuseRing as THREE.Mesh | undefined;

      if (mine.armed) {
        if (coreMesh) {
          const coreMat = coreMesh.material as THREE.MeshBasicMaterial;
          const flash = Math.sin(this.animTime * 24) > 0;
          coreMat.color.setHex(flash ? 0xffffff : 0xff4433);
          coreMat.opacity = 1;
        }
        if (blastWarning) {
          blastWarning.visible = true;
          blastWarning.scale.setScalar(mine.blastRadius);
          const wMat = blastWarning.material as THREE.MeshBasicMaterial;
          wMat.color.setHex(0xd46b54);
          wMat.opacity = 0.28 + 0.14 * Math.sin(this.animTime * 12);
        }
        if (fuseRing) {
          fuseRing.visible = true;
          const ratio = Math.max(0.08, mine.fuseTimer / Math.max(0.1, mine.maxFuse));
          fuseRing.scale.setScalar(ratio * mine.blastRadius);
        }
      } else {
        if (coreMesh) {
          const coreMat = coreMesh.material as THREE.MeshBasicMaterial;
          coreMat.color.setHex(isFriendly ? 0x88b7c4 : 0xe8a863);
          coreMat.opacity = 0.65 + 0.25 * Math.sin(this.animTime * 4 + mine.orbitAngle);
        }
        if (blastWarning) blastWarning.visible = false;
        if (fuseRing) fuseRing.visible = false;
      }
    }

    for (const [id, vis] of this.mineVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        disposeObjectTree(vis.group);
        this.mineVisuals.delete(id);
      }
    }
  }

  private syncEnemies(state: GameState, dt: number): void {
    const activeIds = new Set<string>();
    const localPlayer = state.players[state.localPlayerId];
    const localFocusId = localPlayer?.input.focusEnemyId ?? null;
    let focusedEnemy: EnemyShip | null = null;

    for (const enemy of state.enemies) {
      activeIds.add(enemy.id);
      if (enemy.id === localFocusId) {
        focusedEnemy = enemy;
      }

      const hasShieldBar = enemy.maxShield > 0;
      const needsAoeShield = (enemy.aoeShieldRadius ?? 0) > 0;
      let vis = this.enemyVisuals.get(enemy.id);
      if (
        !vis ||
        vis.kind !== enemy.kind ||
        vis.enemyClass !== enemy.enemyClass ||
        vis.faction !== enemy.faction ||
        vis.disposition !== enemy.disposition ||
        vis.hasShieldBar !== hasShieldBar ||
        Boolean(vis.aoeShieldGroup) !== needsAoeShield
      ) {
        const prevShield = vis ? vis.prevShield : enemy.shield;
        const shieldFlash = vis ? vis.shieldFlash : 0;
        const brokenPartIds = vis ? vis.brokenPartIds : new Set<string>();
        if (vis) {
          this.scene.remove(vis.root);
          disposeObjectTree(vis.root);
        }
        const root = new THREE.Group();
        const shipGroup = buildEnemyShipGroup(enemy, state.playerFaction.accentHex);
        root.add(shipGroup);

        const barWidth =
          enemy.enemyClass === 'dreadnought'
            ? 76
            : enemy.kind === 'bounty'
            ? 64
            : enemy.enemyClass === 'scout'
            ? 36
            : 48;
        const barY =
          enemy.enemyClass === 'dreadnought'
            ? 48
            : enemy.kind === 'bounty'
            ? 39
            : enemy.enemyClass === 'scout'
            ? 22
            : 28;
        const { group: hpBarGroup, hpFill, shieldFill } = this.createEnemyHpBar(
          barWidth,
          hasShieldBar
        );
        hpBarGroup.position.set(0, barY, 0.9);
        root.add(hpBarGroup);

        let aoeShieldGroup: THREE.Group | null = null;
        if (needsAoeShield) {
          aoeShieldGroup = new THREE.Group();
          aoeShieldGroup.position.z = -0.4;
          const discMat = new THREE.MeshBasicMaterial({
            color: 0xd46b54,
            transparent: true,
            opacity: 0.14,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 48), discMat);
          const rimMat = new THREE.MeshBasicMaterial({
            color: 0xf08a5d,
            transparent: true,
            opacity: 0.55,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
          const rim = new THREE.Mesh(new THREE.RingGeometry(0.955, 1.0, 48), rimMat);
          rim.position.z = 0.05;
          aoeShieldGroup.add(disc);
          aoeShieldGroup.add(rim);
          aoeShieldGroup.userData.discMat = discMat;
          aoeShieldGroup.userData.rimMat = rimMat;
          aoeShieldGroup.visible = false;
          root.add(aoeShieldGroup);
        }

        if (enemy.breakableParts) {
          for (const part of enemy.breakableParts) {
            if (part.broken) brokenPartIds.add(part.id);
          }
        }

        const cargoBadge = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.cargoBadgeTex,
            color: 0xe8a863,
            transparent: true,
            depthWrite: false,
            opacity: 0.95,
          }),
        );
        cargoBadge.scale.set(14, 14, 1);
        cargoBadge.position.set(17, barY - 6, 1.0);
        cargoBadge.visible = false;
        root.add(cargoBadge);

        this.scene.add(root);
        vis = {
          root,
          shipGroup,
          hpBarGroup,
          hpFill,
          shieldFill,
          aoeShieldGroup,
          cargoBadge,
          brokenPartIds,
          kind: enemy.kind,
          enemyClass: enemy.enemyClass,
          faction: enemy.faction,
          disposition: enemy.disposition,
          hasShieldBar,
          prevShield,
          shieldFlash,
        };
        this.enemyVisuals.set(enemy.id, vis);
      }

      vis.root.position.set(enemy.x, enemy.y, 5);
      vis.shipGroup.rotation.z = enemy.angle;

      // Visual cargo indicator on neutral & enemy ships carrying cargo
      const hasCargo = (enemy.stolenCargo?.some((c) => c.amount > 0)) ?? false;
      vis.cargoBadge.visible = hasCargo;
      if (hasCargo) {
        const hasContraband = enemy.stolenCargo.some((c) => c.id === 'contraband' && c.amount > 0);
        (vis.cargoBadge.material as THREE.SpriteMaterial).color.setHex(
          hasContraband ? 0xd46b54 : 0xe8a863,
        );
      }

      const crown = vis.shipGroup.userData.crownRing as THREE.Mesh | undefined;
      if (crown) {
        crown.rotation.z += dt * 1.4;
        (crown.material as THREE.MeshBasicMaterial).opacity =
          0.55 + 0.25 * Math.sin(this.animTime * 3.5);
      }

      // Shield hit detection & shimmer
      if (enemy.shield < vis.prevShield - 0.5) {
        vis.shieldFlash = 0.28;
      }
      vis.prevShield = enemy.shield;
      vis.shieldFlash = Math.max(0, vis.shieldFlash - dt);

      const shieldRing = vis.shipGroup.userData.shieldRing as THREE.Mesh | null | undefined;
      if (shieldRing) {
        const sMat = shieldRing.material as THREE.MeshBasicMaterial;
        if (vis.shieldFlash > 0) {
          shieldRing.visible = true;
          sMat.color.setHex(0xcbeeff);
          sMat.opacity = 0.34 + (vis.shieldFlash / 0.28) * 0.56;
        } else if (enemy.shield > 0) {
          shieldRing.visible = true;
          sMat.color.setHex(0x8ecde0);
          sMat.opacity = 0.2 + 0.08 * Math.sin(this.animTime * 3.8 + enemy.x * 0.03);
        } else {
          shieldRing.visible = false;
        }
      }

      const distToCam = Math.hypot(enemy.x - this.camX, enemy.y - this.camY);

      // AoE damage shield aura
      if (vis.aoeShieldGroup) {
        const aoeRadius = enemy.aoeShieldRadius ?? 0;
        const showAoe = aoeRadius > 0 && enemy.shield > 0 && enemy.disposition === 'hostile';
        vis.aoeShieldGroup.visible = showAoe;
        if (showAoe) {
          vis.aoeShieldGroup.scale.setScalar(aoeRadius);
          const discMat = vis.aoeShieldGroup.userData.discMat as THREE.MeshBasicMaterial | undefined;
          const rimMat = vis.aoeShieldGroup.userData.rimMat as THREE.MeshBasicMaterial | undefined;
          if (discMat) {
            discMat.opacity = 0.14 + 0.06 * Math.sin(this.animTime * 4.5);
          }
          if (rimMat) {
            rimMat.opacity = 0.55;
          }
        }
      }

      // Breakable Dreadnought pieces
      const breakableMeshes = vis.shipGroup.userData.breakableMeshes as
        | Record<string, THREE.Object3D>
        | undefined;
      if (enemy.breakableParts && breakableMeshes) {
        const cos = Math.cos(enemy.angle);
        const sin = Math.sin(enemy.angle);
        for (const part of enemy.breakableParts) {
          const mesh = breakableMeshes[part.id];
          if (mesh) {
            mesh.visible = !part.broken;
          }
          if (part.broken && !vis.brokenPartIds.has(part.id)) {
            vis.brokenPartIds.add(part.id);
            const wx = enemy.x + part.offsetX * cos - part.offsetY * sin;
            const wy = enemy.y + part.offsetX * sin + part.offsetY * cos;
            this.spawnBurst(wx, wy, 0xe8a863, 14);
            this.spawnSonarRing(wx, wy, 48, 0xd46b54);
            this.triggerHitShake(6);
          }
        }
      }

      // Visible for ALL surrounding ships within 720 world units of camera
      const showBars = distToCam <= 720 || enemy.id === localFocusId;
      vis.hpBarGroup.visible = showBars;
      if (showBars) {
        const hpRatio = Math.max(0, Math.min(1, enemy.hp / Math.max(1, enemy.maxHp)));
        vis.hpFill.visible = hpRatio > 0.002;
        if (vis.hpFill.visible) {
          vis.hpFill.scale.x = Math.max(0.02, hpRatio);
        }
        const hpColor =
          enemy.disposition === 'hostile'
            ? 0xd46b54
            : enemy.disposition === 'friendly'
            ? 0x7ea88e
            : 0xe8c47d;
        (vis.hpFill.material as THREE.MeshBasicMaterial).color.setHex(hpColor);

        if (vis.shieldFill && enemy.maxShield > 0) {
          const shieldRatio = Math.max(0, Math.min(1, enemy.shield / Math.max(1, enemy.maxShield)));
          vis.shieldFill.visible = shieldRatio > 0.002;
          if (vis.shieldFill.visible) {
            vis.shieldFill.scale.x = Math.max(0.02, shieldRatio);
          }
        }
      }
    }

    for (const [id, vis] of this.enemyVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.root);
        disposeObjectTree(vis.root);
        this.enemyVisuals.delete(id);
      }
    }

    if (focusedEnemy) {
      this.focusReticle.visible = true;
      this.focusReticle.position.set(focusedEnemy.x, focusedEnemy.y, 6);
      this.focusReticle.rotation.z += dt * 1.5;
      const pulse =
        focusedEnemy.enemyClass === 'dreadnought'
          ? 1.8
          : focusedEnemy.kind === 'bounty'
          ? 1.35
          : 1.0;
      this.focusReticle.scale.setScalar(pulse + 0.08 * Math.sin(this.animTime * 6));
    } else {
      this.focusReticle.visible = false;
    }
  }

  private syncPlayers(state: GameState, dt: number): void {
    const activeIds = new Set<PlayerId>();
    const playerAccentHex = state.playerFaction.accentHex;
    const playerColor = state.playerFaction.color;

    for (const player of Object.values(state.players)) {
      activeIds.add(player.id);
      const sig = getLoadoutSignature(player, playerAccentHex);
      const isRemote = player.id !== state.localPlayerId;
      let vis = this.playerVisuals.get(player.id);

      if (!vis) {
        const root = new THREE.Group();
        const shipGroup = buildPlayerShipGroup(player, playerAccentHex);
        root.add(shipGroup);

        let badgeSprite: THREE.Sprite | null = null;
        if (isRemote) {
          badgeSprite = createCallsignBadge(player.callsign, playerColor);
          badgeSprite.position.set(0, 29, 0.8);
          root.add(badgeSprite);
        }

        const cargoBadge = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.cargoBadgeTex,
            color: 0xe8a863,
            transparent: true,
            depthWrite: false,
            opacity: 0.95,
          }),
        );
        cargoBadge.scale.set(14, 14, 1);
        cargoBadge.position.set(18, 17, 1.0);
        cargoBadge.visible = false;
        root.add(cargoBadge);

        this.scene.add(root);
        vis = {
          root,
          shipGroup,
          loadoutSignature: sig,
          prevShield: player.shield,
          shieldFlash: 0,
          trailTimer: 0,
          badgeSprite,
          cargoBadge,
          callsign: player.callsign,
          factionColor: playerColor,
        };
        this.playerVisuals.set(player.id, vis);
      } else if (vis.loadoutSignature !== sig) {
        vis.root.remove(vis.shipGroup);
        disposeObjectTree(vis.shipGroup);
        vis.shipGroup = buildPlayerShipGroup(player, playerAccentHex);
        vis.loadoutSignature = sig;
        vis.root.add(vis.shipGroup);
      }

      if (isRemote) {
        if (
          !vis.badgeSprite ||
          vis.callsign !== player.callsign ||
          vis.factionColor !== playerColor
        ) {
          if (vis.badgeSprite) {
            vis.root.remove(vis.badgeSprite);
            vis.badgeSprite.material.map?.dispose();
            vis.badgeSprite.material.dispose();
          }
          vis.badgeSprite = createCallsignBadge(player.callsign, playerColor);
          vis.badgeSprite.position.set(0, 29, 0.8);
          vis.root.add(vis.badgeSprite);
          vis.callsign = player.callsign;
          vis.factionColor = playerColor;
        }
      } else if (vis.badgeSprite) {
        vis.root.remove(vis.badgeSprite);
        vis.badgeSprite.material.map?.dispose();
        vis.badgeSprite.material.dispose();
        vis.badgeSprite = null;
      }

      vis.root.visible = player.alive;
      vis.root.position.set(player.x, player.y, 5);
      vis.shipGroup.rotation.z = player.angle;

      // Visual cargo indicator on player ship when carrying cargo or unequipped gear
      const playerCargoUsed = getPlayerCargoUsed(player);
      vis.cargoBadge.visible = player.alive && playerCargoUsed > 0;
      if (vis.cargoBadge.visible) {
        const cMat = vis.cargoBadge.material as THREE.SpriteMaterial;
        cMat.color.setHex((player.cargo.contraband ?? 0) > 0 ? 0xd46b54 : 0xe8a863);
      }

      // Shield flash detection
      if (player.shield < vis.prevShield - 0.5) {
        vis.shieldFlash = 0.28;
      }
      vis.prevShield = player.shield;
      vis.shieldFlash = Math.max(0, vis.shieldFlash - dt);

      const shieldRing = vis.shipGroup.userData.shieldRing as THREE.Mesh | null | undefined;
      if (shieldRing) {
        const sMat = shieldRing.material as THREE.MeshBasicMaterial;
        if (vis.shieldFlash > 0) {
          shieldRing.visible = true;
          sMat.color.setHex(0xf2e7d3);
          sMat.opacity = 0.25 + (vis.shieldFlash / 0.28) * 0.6;
        } else if (player.shield > 0) {
          shieldRing.visible = true;
          sMat.color.setHex(playerAccentHex);
          sMat.opacity = 0.2;
        } else {
          shieldRing.visible = false;
        }
      }

      // Thruster flame scaling & warm engine trails
      const speed = Math.hypot(player.vx, player.vy);
      const isMoving = speed > 18 || Math.hypot(player.input.moveX, player.input.moveY) > 0.12;
      const boosting =
        player.alive &&
        player.input.boost &&
        isMoving &&
        (player.boostCooldown ?? 0) <= 0 &&
        player.fuel > 0;
      const flicker = 0.88 + 0.24 * Math.sin(this.animTime * 28 + player.x * 0.1);
      const flameX = (boosting ? 1.65 : isMoving ? 1.1 : 0.35) * flicker;

      const flames = vis.shipGroup.userData.thrusterFlames as THREE.Mesh[] | undefined;
      if (flames) {
        for (const flame of flames) {
          flame.scale.set(flameX, boosting ? 1.2 : 0.95, 1);
          const fMat = flame.material as THREE.MeshBasicMaterial;
          fMat.color.setHex(boosting ? 0xf6d89c : 0xe8a863);
          fMat.opacity = boosting ? 0.95 : isMoving ? 0.82 : 0.4;
        }
      }

      if (player.alive && isMoving) {
        vis.trailTimer += dt;
        const interval = boosting ? 0.025 : 0.055;
        if (vis.trailTimer >= interval) {
          vis.trailTimer = 0;
          const tailDist = 17;
          const tx = player.x - Math.cos(player.angle) * tailDist;
          const ty = player.y - Math.sin(player.angle) * tailDist;
          const trailColor = boosting ? 0xf2e7d3 : playerAccentHex;
          this.spawnTrailParticle(
            tx + (Math.random() - 0.5) * 4,
            ty + (Math.random() - 0.5) * 4,
            -Math.cos(player.angle) * 28 + (Math.random() - 0.5) * 16,
            -Math.sin(player.angle) * 28 + (Math.random() - 0.5) * 16,
            trailColor,
            boosting
          );
        }
      }
    }

    for (const [id, vis] of this.playerVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.root);
        disposeObjectTree(vis.root);
        this.playerVisuals.delete(id);
      }
    }
  }

  private syncProjectiles(state: GameState): void {
    // Grow or shrink pooled projectile meshes cleanly
    while (this.projectileMeshes.length < state.projectiles.length) {
      const grp = new THREE.Group();
      const bodyMat = new THREE.MeshBasicMaterial({
        color: 0xe8a863,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const body = new THREE.Mesh(this.projBodyGeo, bodyMat);

      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xf2e7d3,
        transparent: true,
        opacity: 0.98,
        depthWrite: false,
      });
      const core = new THREE.Mesh(this.projCoreGeo, coreMat);
      core.position.z = 0.05;

      grp.add(body);
      grp.add(core);
      grp.userData.bodyMat = bodyMat;
      grp.position.z = 10;
      this.scene.add(grp);
      this.projectileMeshes.push(grp);
    }

    for (let i = 0; i < this.projectileMeshes.length; i++) {
      const grp = this.projectileMeshes[i];
      if (i >= state.projectiles.length) {
        grp.visible = false;
        continue;
      }

      const p = state.projectiles[i];
      grp.visible = true;
      grp.position.set(p.x, p.y, 10);
      grp.rotation.z = Math.atan2(p.vy, p.vx);

      const bodyMat = grp.userData.bodyMat as THREE.MeshBasicMaterial;
      const archColor = WEAPON_ARCHETYPES[p.archetype]?.color ?? 0xe8a863;
      if (p.fromFriendlyPlanet) {
        bodyMat.color.setHex(factionOwnerColor(p.faction, state.playerFaction.accentHex));
      } else if (!p.fromPlayer && p.archetype === 'missile') {
        bodyMat.color.setHex(0xff7755);
      } else {
        bodyMat.color.setHex(p.fromPlayer ? archColor : p.faction === 'bandit' ? 0xd46b54 : archColor);
      }

      if (p.archetype === 'rail') {
        grp.scale.set(1.65, 0.85, 1);
      } else if (p.archetype === 'flak') {
        grp.scale.set(0.62, 1.15, 1);
      } else if (p.archetype === 'missile') {
        if (!p.fromPlayer) {
          grp.scale.set(1.2, 1.45, 1);
        } else {
          grp.scale.set(1.1, 1.35, 1);
        }
      } else {
        grp.scale.set(1.0, 1.0, 1);
      }
    }
  }

  private updateFx(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        this.fxGroup.remove(pt.mesh);
        (pt.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
        continue;
      }
      pt.mesh.position.x += pt.vx * dt;
      pt.mesh.position.y += pt.vy * dt;
      pt.vx *= Math.pow(0.15, dt);
      pt.vy *= Math.pow(0.15, dt);

      const t = 1 - pt.life / pt.maxLife;
      const scale = pt.startScale + (pt.endScale - pt.startScale) * t;
      pt.mesh.scale.setScalar(scale);
      (pt.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.9;
    }

    for (let i = this.sonarRings.length - 1; i >= 0; i--) {
      const ring = this.sonarRings[i];
      ring.life -= dt;
      if (ring.life <= 0) {
        this.fxGroup.remove(ring.mesh);
        (ring.mesh.material as THREE.Material).dispose();
        this.sonarRings.splice(i, 1);
        continue;
      }
      const t = 1 - ring.life / ring.maxLife;
      const eased = 1 - Math.pow(1 - t, 2.2);
      ring.mesh.scale.setScalar(10 + eased * ring.maxRadius);
      (ring.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.85;
    }
  }

  private syncFogOfWar(state: GameState): void {
    const span = state.worldRadius * 2.3;
    const resetRequired =
      this.fogSeed !== state.seed ||
      Math.abs(this.fogWorldSpan - span) > 1 ||
      state.fogRevealPoints.length < this.revealedFogCount;

    if (resetRequired) {
      this.fogSeed = state.seed;
      this.fogWorldSpan = span;
      this.revealedFogCount = 0;

      this.fogMesh.scale.set(span, span, 1);
      this.fogCtx.globalCompositeOperation = 'source-over';
      this.fogCtx.clearRect(0, 0, this.fogCanvas.width, this.fogCanvas.height);
      this.fogCtx.fillStyle = 'rgba(16, 19, 30, 0.90)';
      this.fogCtx.fillRect(0, 0, this.fogCanvas.width, this.fogCanvas.height);
      this.fogTexture.needsUpdate = true;
    }

    if (this.revealedFogCount < state.fogRevealPoints.length) {
      const cSize = this.fogCanvas.width;
      this.fogCtx.globalCompositeOperation = 'destination-out';

      for (let i = this.revealedFogCount; i < state.fogRevealPoints.length; i++) {
        const pt = state.fogRevealPoints[i];
        const cx = ((pt.x + span * 0.5) / span) * cSize;
        const cy = ((span * 0.5 - pt.y) / span) * cSize;
        const cr = (pt.radius / span) * cSize;

        const grad = this.fogCtx.createRadialGradient(cx, cy, cr * 0.52, cx, cy, cr);
        grad.addColorStop(0, 'rgba(0, 0, 0, 1)');
        grad.addColorStop(0.72, 'rgba(0, 0, 0, 0.72)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

        this.fogCtx.fillStyle = grad;
        this.fogCtx.beginPath();
        this.fogCtx.arc(cx, cy, cr, 0, Math.PI * 2);
        this.fogCtx.fill();
      }

      this.fogCtx.globalCompositeOperation = 'source-over';
      this.revealedFogCount = state.fogRevealPoints.length;
      this.fogTexture.needsUpdate = true;
    }
  }

  private updateCameraAndParallax(state: GameState, dt: number): void {
    const localPlayer = state.players[state.localPlayerId];
    if (localPlayer) {
      const dist = Math.hypot(localPlayer.x - this.camX, localPlayer.y - this.camY);
      if (!this.camInitialized || dist > 650) {
        this.camX = localPlayer.x;
        this.camY = localPlayer.y;
        this.camInitialized = true;
      } else {
        const lerp = 1 - Math.exp(-8.5 * Math.min(dt, 0.1));
        this.camX += (localPlayer.x - this.camX) * lerp;
        this.camY += (localPlayer.y - this.camY) * lerp;
      }
    }

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeIntensity > 0.05) {
      shakeX = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      shakeY = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-12 * Math.min(dt, 0.1));
    } else {
      this.shakeIntensity = 0;
    }

    this.camera.position.set(this.camX + shakeX, this.camY + shakeY, 200);

    // Subtle parallax & twinkle on backdrop
    this.starLayerFar.position.x = this.camX * 0.65;
    this.starLayerFar.position.y = this.camY * 0.65;
    (this.starLayerFar.material as THREE.PointsMaterial).opacity =
      0.66 + 0.1 * Math.sin(this.animTime * 1.1);

    this.starLayerNear.position.x = this.camX * 0.35;
    this.starLayerNear.position.y = this.camY * 0.35;
    (this.starLayerNear.material as THREE.PointsMaterial).opacity =
      0.8 + 0.12 * Math.cos(this.animTime * 1.6);

    for (const neb of this.nebulaPlanes) {
      neb.mesh.position.x = neb.baseX + this.camX * 0.55;
      neb.mesh.position.y = neb.baseY + this.camY * 0.55;
    }
  }

  private createEventVisual(ev: WorldEvent): EventVisual {
    const group = new THREE.Group();
    let beaconCore: THREE.Mesh | null = null;
    let debrisGroup: THREE.Group | null = null;
    let interactRing: THREE.LineLoop | null = null;
    let interactFill: THREE.Mesh | null = null;

    const beaconRing = new THREE.LineLoop(
      makeCircleLoopGeometry(ev.phase === 'uninvestigated' ? 46 : 26, 48),
      new THREE.LineBasicMaterial({
        color: ev.phase === 'uninvestigated' ? 0xe8a863 : 0x7ea88e,
        transparent: true,
        opacity: ev.phase === 'uninvestigated' ? 0.72 : 0.0,
        depthWrite: false,
      }),
    );
    beaconRing.position.z = -1.2;
    group.add(beaconRing);

    if (ev.phase === 'uninvestigated') {
      beaconCore = new THREE.Mesh(
        new THREE.CircleGeometry(9, 16),
        new THREE.MeshBasicMaterial({
          color: 0xe8a863,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        }),
      );
      beaconCore.position.z = -0.8;
      group.add(beaconCore);
    } else if (ev.kind === 'debris_field') {
      debrisGroup = buildDebrisFieldGroup(ev.ring);
      debrisGroup.position.z = -0.5;
      group.add(debrisGroup);

      interactRing = new THREE.LineLoop(
        makeCircleLoopGeometry(DEBRIS_SALVAGE_RADIUS, 64),
        new THREE.LineBasicMaterial({
          color: 0xe8a863,
          transparent: true,
          opacity: 0.65,
          depthWrite: false,
        }),
      );
      interactRing.position.z = -1.4;
      group.add(interactRing);

      interactFill = new THREE.Mesh(
        new THREE.RingGeometry(DEBRIS_SALVAGE_RADIUS - 4, DEBRIS_SALVAGE_RADIUS + 4, 64),
        new THREE.MeshBasicMaterial({
          color: 0xe8a863,
          transparent: true,
          opacity: 0.14,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      interactFill.position.z = -1.5;
      group.add(interactFill);
    } else if (ev.kind === 'escort_convoy') {
      interactRing = new THREE.LineLoop(
        makeCircleLoopGeometry(ESCORT_INTERACT_RADIUS, 64),
        new THREE.LineBasicMaterial({
          color: 0x7ea88e,
          transparent: true,
          opacity: 0.72,
          depthWrite: false,
        }),
      );
      interactRing.position.z = -1.4;
      group.add(interactRing);

      interactFill = new THREE.Mesh(
        new THREE.RingGeometry(ESCORT_INTERACT_RADIUS - 5, ESCORT_INTERACT_RADIUS + 3, 64),
        new THREE.MeshBasicMaterial({
          color: 0x7ea88e,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      interactFill.position.z = -1.5;
      group.add(interactFill);
    }

    this.scene.add(group);
    return {
      group,
      kind: ev.kind,
      phase: ev.phase,
      beaconRing,
      beaconCore,
      debrisGroup,
      interactRing,
      interactFill,
    };
  }

  private syncWorldEvents(state: GameState, dt: number): void {
    while (this.eventLinesGroup.children.length > 0) {
      const child = this.eventLinesGroup.children[0];
      this.eventLinesGroup.remove(child);
      disposeObjectTree(child);
    }

    const activeIds = new Set<string>();
    const localPlayer = state.players[state.localPlayerId];
    const locById = new Map<string, { x: number; y: number }>();
    for (const p of state.planets) locById.set(p.id, p);
    for (const s of state.stations) locById.set(s.id, s);

    for (const ev of state.worldEvents ?? []) {
      if (ev.phase !== 'uninvestigated' && ev.phase !== 'active') continue;
      activeIds.add(ev.id);

      let vis = this.eventVisuals.get(ev.id);
      if (vis && (vis.phase !== ev.phase || vis.kind !== ev.kind)) {
        this.scene.remove(vis.group);
        disposeObjectTree(vis.group);
        this.eventVisuals.delete(ev.id);
        vis = undefined;
      }
      if (!vis) {
        vis = this.createEventVisual(ev);
        this.eventVisuals.set(ev.id, vis);
      }

      // Track live convoy position when active
      let ex = ev.x;
      let ey = ev.y;
      if (ev.phase === 'active' && ev.kind === 'escort_convoy' && ev.escortShipId) {
        const ship = state.enemies.find((e) => e.id === ev.escortShipId && e.hp > 0);
        if (ship) {
          ex = ship.x;
          ey = ship.y;
        }
      }
      vis.group.position.set(ex, ey, -3);

      const pulse = 0.5 + 0.5 * Math.sin(this.animTime * 3.4);

      if (ev.phase === 'uninvestigated') {
        const scale = 0.92 + pulse * 0.24;
        vis.beaconRing.scale.setScalar(scale);
        (vis.beaconRing.material as THREE.LineBasicMaterial).opacity = 0.35 + pulse * 0.45;
        if (vis.beaconCore) {
          vis.beaconCore.scale.setScalar(0.85 + pulse * 0.3);
          (vis.beaconCore.material as THREE.MeshBasicMaterial).opacity = 0.45 + pulse * 0.45;
        }
      } else if (ev.kind === 'debris_field') {
        if (vis.debrisGroup) {
          const core = vis.debrisGroup.userData.coreGroup as THREE.Group | undefined;
          const shards = vis.debrisGroup.userData.shardsGroup as THREE.Group | undefined;
          if (core) core.rotation.z += dt * 0.16;
          if (shards) shards.rotation.z -= dt * 0.22;
        }
        const playerInRange =
          localPlayer?.alive &&
          Math.hypot(localPlayer.x - ex, localPlayer.y - ey) <= DEBRIS_SALVAGE_RADIUS;
        if (vis.interactRing) {
          (vis.interactRing.material as THREE.LineBasicMaterial).opacity = playerInRange
            ? 0.85
            : 0.45 + pulse * 0.25;
        }
        if (vis.interactFill) {
          (vis.interactFill.material as THREE.MeshBasicMaterial).opacity = playerInRange
            ? 0.24 + pulse * 0.12
            : 0.08 + pulse * 0.06;
        }

        // Draw amber salvage beam & packets only once player explicitly starts salvage inside ring
        if (ev.salvageStarted && playerInRange && localPlayer) {
          const beamLine = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(ex, ey, 1.5),
              new THREE.Vector3(localPlayer.x, localPlayer.y, 1.5),
            ]),
            new THREE.LineBasicMaterial({
              color: 0xe8a863,
              transparent: true,
              opacity: 0.8,
              depthWrite: false,
            }),
          );
          this.eventLinesGroup.add(beamLine);

          for (let i = 0; i < 3; i++) {
            const t = (this.animTime * 1.1 + i / 3) % 1;
            const px = ex + (localPlayer.x - ex) * t;
            const py = ey + (localPlayer.y - ey) * t;
            const packet = new THREE.Sprite(
              new THREE.SpriteMaterial({
                map: this.glowAmberTex,
                color: 0xf6d89c,
                transparent: true,
                opacity: 0.92,
                depthWrite: false,
              }),
            );
            packet.scale.set(14, 14, 1);
            packet.position.set(px, py, 2.2);
            this.eventLinesGroup.add(packet);
          }
        }
      } else if (ev.kind === 'escort_convoy') {
        const awaitingStart = !ev.escortStarted;
        const playerInRange =
          awaitingStart &&
          localPlayer?.alive &&
          Math.hypot(localPlayer.x - ex, localPlayer.y - ey) <= ESCORT_INTERACT_RADIUS;
        if (vis.interactRing) {
          vis.interactRing.visible = awaitingStart;
          if (awaitingStart) {
            (vis.interactRing.material as THREE.LineBasicMaterial).opacity = playerInRange
              ? 0.92
              : 0.52 + pulse * 0.28;
          }
        }
        if (vis.interactFill) {
          vis.interactFill.visible = awaitingStart;
          if (awaitingStart) {
            (vis.interactFill.material as THREE.MeshBasicMaterial).opacity = playerInRange
              ? 0.28 + pulse * 0.14
              : 0.1 + pulse * 0.08;
          }
        }

        // Draw dashed sage escort route line to destination once escort starts
        if (ev.escortStarted && ev.destLocationId) {
          const dest = locById.get(ev.destLocationId);
          if (dest) {
            const geo = new THREE.BufferGeometry().setFromPoints([
              new THREE.Vector3(ex, ey, -1.6),
              new THREE.Vector3(dest.x, dest.y, -1.6),
            ]);
            const mat = new THREE.LineDashedMaterial({
              color: 0x7ea88e,
              dashSize: 18,
              gapSize: 14,
              transparent: true,
              opacity: 0.62,
              depthWrite: false,
            });
            const guide = new THREE.Line(geo, mat);
            guide.computeLineDistances();
            this.eventLinesGroup.add(guide);
          }
        }
      }
    }

    for (const [id, vis] of this.eventVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.group);
        disposeObjectTree(vis.group);
        this.eventVisuals.delete(id);
      }
    }
  }

  render(state: GameState, dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    this.animTime += safeDt;

    this.updateCameraAndParallax(state, safeDt);
    this.ensureFrontierGuides(state);
    this.syncPlanets(state, safeDt);
    this.syncStations(state, safeDt);
    this.syncRoutesAndRelays(state);
    this.syncWorldEvents(state, safeDt);
    this.syncTethersProbesCouriersLoot(state, safeDt);
    this.syncMines(state, safeDt);
    this.syncEnemies(state, safeDt);
    this.syncPlayers(state, safeDt);
    this.syncProjectiles(state);
    this.updateFx(safeDt);
    this.syncFogOfWar(state);

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const vis of this.planetVisuals.values()) {
      this.scene.remove(vis.group);
      disposeObjectTree(vis.group);
      vis.texture.dispose();
    }
    this.planetVisuals.clear();

    for (const vis of this.stationVisuals.values()) {
      this.scene.remove(vis.group);
      disposeObjectTree(vis.group);
    }
    this.stationVisuals.clear();

    for (const vis of this.eventVisuals.values()) {
      this.scene.remove(vis.group);
      disposeObjectTree(vis.group);
    }
    this.eventVisuals.clear();

    for (const vis of this.playerVisuals.values()) {
      this.scene.remove(vis.root);
      disposeObjectTree(vis.root);
      if (vis.badgeSprite) {
        vis.badgeSprite.material.map?.dispose();
        vis.badgeSprite.material.dispose();
      }
    }
    this.playerVisuals.clear();

    for (const vis of this.enemyVisuals.values()) {
      this.scene.remove(vis.root);
      disposeObjectTree(vis.root);
    }
    this.enemyVisuals.clear();

    for (const vis of this.mineVisuals.values()) {
      this.scene.remove(vis.group);
      disposeObjectTree(vis.group);
    }
    this.mineVisuals.clear();

    for (const grp of this.probeVisuals.values()) {
      this.scene.remove(grp);
      disposeObjectTree(grp);
    }
    this.probeVisuals.clear();

    for (const cVis of this.courierVisuals.values()) {
      this.scene.remove(cVis.group);
      disposeObjectTree(cVis.group);
    }
    this.courierVisuals.clear();

    for (const lVis of this.lootVisuals.values()) {
      this.scene.remove(lVis.group);
      disposeObjectTree(lVis.group);
    }
    this.lootVisuals.clear();

    for (const grp of this.projectileMeshes) {
      this.scene.remove(grp);
      disposeObjectTree(grp);
    }
    this.projectileMeshes = [];

    disposeObjectTree(this.backdropGroup);
    disposeObjectTree(this.ringGuidesGroup);
    disposeObjectTree(this.routesGroup);
    disposeObjectTree(this.relaysGroup);
    disposeObjectTree(this.eventLinesGroup);
    disposeObjectTree(this.tetherGroup);
    disposeObjectTree(this.fxGroup);
    disposeObjectTree(this.focusReticle);
    if (this.boundaryRing) {
      disposeObjectTree(this.boundaryRing);
    }

    this.fogMesh.geometry.dispose();
    this.fogMaterial.dispose();
    this.fogTexture.dispose();

    this.glowAmberTex.dispose();
    this.glowCreamTex.dispose();
    this.starTex.dispose();
    this.nebulaTex.dispose();
    this.cargoBadgeTex.dispose();
    this.factionEmblemTex?.dispose();
    for (const tex of this.colonyFocusTextures.values()) {
      tex.dispose();
    }
    this.colonyFocusTextures.clear();
    this.particleGeo.dispose();
    this.sonarGeo.dispose();
    this.projBodyGeo.dispose();
    this.projCoreGeo.dispose();

    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
