import {
  addCargo,
  BASE_MAX_ROUTES,
  ESCORT_CLEAR_COST,
  getCargoUsed,
  getResourceCount,
  highestQualityAvailable,
  isRatedResource,
  removeCargo,
  RESOURCES,
} from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  ResourceId,
  ResourceQuality,
  TradeRoute,
} from '../core/types';
import { getColonyStorageCap } from './colonies';
import { getLocationById, getResourcePrice } from './economy';
import { createEnemyShip, qualityForRing } from './enemyFactory';

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

export function areRoutesUnlocked(state: GameState): boolean {
  return hasTechLocal(state, 'col_logistics');
}

export function getMaxRoutes(state: GameState): number {
  if (!areRoutesUnlocked(state)) return BASE_MAX_ROUTES;
  let max = BASE_MAX_ROUTES + 3; // Automated Logistics unlocks first 3 routes
  if (hasTechLocal(state, 'col_freight_grid')) max += 2;
  if (hasTechLocal(state, 'col_refining')) max += 2;
  if (hasTechLocal(state, 'rel_convoys')) max += 3;
  return max;
}

export function isRouteToStation(state: GameState, route: TradeRoute): boolean {
  const toLoc = getLocationById(state, route.toPlanetId);
  return Boolean(toLoc && !('biome' in toLoc));
}

export function isRouteRoundRobin(state: GameState, route: TradeRoute): boolean {
  let count = 0;
  for (const r of state.routes) {
    if (
      r.active &&
      r.fromPlanetId === route.fromPlanetId &&
      r.resourceId === route.resourceId
    ) {
      count += 1;
      if (count >= 2) return true;
    }
  }
  return false;
}

export function isRouteProtectedByDefenseShips(
  state: GameState,
  route: TradeRoute,
): boolean {
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  const hasFrom =
    fromLoc &&
    'biome' in fromLoc &&
    fromLoc.owner === 'player' &&
    (fromLoc.defenseLevel ?? 0) >= 3;
  const hasTo =
    toLoc &&
    'biome' in toLoc &&
    toLoc.owner === 'player' &&
    (toLoc.defenseLevel ?? 0) >= 3;
  return Boolean(hasFrom || hasTo);
}

export function createRoute(
  state: GameState,
  player: PlayerShip,
  fromPlanetId: string,
  toPlanetId: string,
  resourceId: ResourceId,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
  quality?: ResourceQuality,
): boolean {
  if (!areRoutesUnlocked(state)) return false;
  if (fromPlanetId === toPlanetId) return false;
  if (state.routes.length >= getMaxRoutes(state)) return false;

  const fromLoc = getLocationById(state, fromPlanetId);
  const toLoc = getLocationById(state, toPlanetId);
  if (!fromLoc || !toLoc) return false;

  const isPlanet = (loc: typeof fromLoc): loc is Planet => 'biome' in loc;
  // Source must be a probed player-owned colony
  if (!isPlanet(fromLoc) || !fromLoc.probed || fromLoc.owner !== 'player') {
    return false;
  }

  // Destination can be another probed player colony or any discovered Trade Space Station
  if (isPlanet(toLoc)) {
    if (!toLoc.probed || toLoc.owner !== 'player') {
      return false;
    }
  } else if (!toLoc.discovered) {
    return false;
  }

  const route: TradeRoute = {
    id: nextId('route'),
    ownerId: player.id,
    fromPlanetId,
    toPlanetId,
    resourceId,
    quality,
    active: true,
    disrupted: false,
    disruptTimer: 0,
    courierProgress: 0,
    courierDirection: 1,
    totalGenerated: 0,
  };

  state.routes.push(route);
  emit({
    kind: 'colony',
    text: '',
    sfx: 'trade',
    worldX: fromLoc.x,
    worldY: fromLoc.y,
  });
  return true;
}

export function deleteRoute(
  state: GameState,
  routeId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const idx = state.routes.findIndex((r) => r.id === routeId);
  if (idx === -1) return false;
  state.routes.splice(idx, 1);

  for (const enemy of state.enemies) {
    if (enemy.routeRaidId === routeId) {
      enemy.routeRaidId = undefined;
    }
  }

  emit({
    kind: 'info',
    text: '',
  });
  return true;
}

export function escortClearRaid(
  state: GameState,
  player: PlayerShip,
  routeId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const route = state.routes.find((r) => r.id === routeId);
  if (!route || !route.disrupted) return false;
  if (player.credits < ESCORT_CLEAR_COST) return false;

  player.credits -= ESCORT_CLEAR_COST;
  state.enemies = state.enemies.filter((e) => e.routeRaidId !== routeId);
  route.disrupted = false;
  route.disruptTimer = 0;

  const pos = getRouteCourierPos(state, route);
  emit({
    kind: 'info',
    text: '',
    sfx: 'trade',
    worldX: pos?.x,
    worldY: pos?.y,
  });
  return true;
}

export function getRouteCourierPos(
  state: GameState,
  route: TradeRoute,
): { x: number; y: number } | null {
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!fromLoc || !toLoc) return null;
  const t = Math.max(0, Math.min(1, route.courierProgress));
  return {
    x: fromLoc.x + (toLoc.x - fromLoc.x) * t,
    y: fromLoc.y + (toLoc.y - fromLoc.y) * t,
  };
}

export function attackRouteCourier(
  state: GameState,
  player: PlayerShip,
  routeId: string,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): EnemyShip | null {
  if (!player.alive) return null;
  const route = state.routes.find((r) => r.id === routeId && r.active);
  if (!route || route.disrupted) return null;

  const pos = getRouteCourierPos(state, route);
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!pos || !fromLoc || !toLoc) return null;

  const tier = Math.max(1, Math.min(4, Math.max(fromLoc.ring, toLoc.ring)));
  const maxHp = 95 + tier * 25;
  const freighter = createEnemyShip({
    id: nextId('enemy'),
    name: `${RESOURCES[route.resourceId].short} Cargo Freighter`,
    kind: 'trader',
    faction: 'neutral',
    disposition: 'hostile',
    provoked: true,
    x: pos.x,
    y: pos.y,
    angle: Math.atan2(toLoc.y - fromLoc.y, toLoc.x - fromLoc.x),
    hp: maxHp,
    maxShield: 35,
    speed: 140,
    damage: 9 + tier * 2,
    range: 340,
    fireRate: 1.25,
    fireCooldown: 0.5,
    tier,
    homeX: pos.x,
    homeY: pos.y,
    routeRaidId: route.id,
    stolenCargo: [
      {
        id: route.resourceId,
        quality: route.quality ?? qualityForRing(tier),
        amount: rng.int(3, 5),
      },
    ],
  });

  state.enemies.push(freighter);
  route.disrupted = true;
  route.disruptTimer = 0;

  emit({
    kind: 'alert',
    text: `Attacking ${freighter.name}`,
    suppressToast: true,
    sfx: 'alert',
    worldX: pos.x,
    worldY: pos.y,
  });

  return freighter;
}

function spawnRouteRaid(
  state: GameState,
  route: TradeRoute,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const pos = getRouteCourierPos(state, route);
  const fromLoc = getLocationById(state, route.fromPlanetId);
  const toLoc = getLocationById(state, route.toPlanetId);
  if (!pos || !fromLoc || !toLoc) return;

  const ring = Math.max(fromLoc.ring, toLoc.ring);
  const tier = Math.max(1, Math.min(4, ring));

  for (let i = 0; i < 2; i++) {
    const angle = rng.range(0, Math.PI * 2);
    const offset = rng.range(45, 95);
    const ex = pos.x + Math.cos(angle) * offset;
    const ey = pos.y + Math.sin(angle) * offset;
    const isSmuggler = i === 1 && rng.next() < 0.5;
    const hp = 70 + tier * 38;
    const maxShield = 12 + tier * 8;

    const raider = createEnemyShip({
      id: nextId('enemy'),
      name: isSmuggler ? 'Route Hijacker' : 'Convoy Raider',
      kind: isSmuggler ? 'smuggler' : 'bandit',
      weaponArchetype: tier >= 3 && i === 0 ? 'missile' : 'pulse',
      faction: 'bandit',
      disposition: 'hostile',
      provoked: true,
      x: ex,
      y: ey,
      angle: angle + Math.PI,
      hp,
      maxShield,
      speed: 165 + tier * 10,
      damage: 9 + tier * 3,
      range: 340,
      fireRate: 1.4,
      fireCooldown: 0.5,
      tier,
      homeX: pos.x,
      homeY: pos.y,
      routeRaidId: route.id,
      stolenCargo:
        i === 0
          ? [
              {
                id: route.resourceId,
                quality: route.quality ?? qualityForRing(tier),
                amount: 1,
              },
            ]
          : [],
    });
    state.enemies.push(raider);
  }

  route.disrupted = true;
  route.disruptTimer = 0;

  // No toast message for raiders — communicated cleanly via the top Raider banner with route tag
  emit({
    kind: 'alert',
    text: '',
    suppressToast: true,
    sfx: 'alert',
    worldX: pos.x,
    worldY: pos.y,
  });
}

function haulRatedCargoFromPlanet(
  fromPlanet: Planet,
  resourceId: ResourceId,
  preferredQuality: ResourceQuality | undefined,
  maxQty: number,
): { qty: number; quality: ResourceQuality } {
  if (maxQty <= 0) return { qty: 0, quality: 'normal' };

  if (!isRatedResource(resourceId)) {
    const taken = removeCargo(fromPlanet.stockpile, resourceId, maxQty);
    return { qty: taken, quality: 'normal' };
  }

  // Pick preferred quality if available, else highest available quality in stockpile
  let chosenQ: ResourceQuality | null = null;
  if (preferredQuality && getResourceCount(fromPlanet.stockpile, resourceId, preferredQuality) > 0) {
    chosenQ = preferredQuality;
  } else {
    chosenQ = highestQualityAvailable(fromPlanet.stockpile, resourceId, 'high');
  }
  if (!chosenQ) return { qty: 0, quality: 'normal' };

  const taken = removeCargo(fromPlanet.stockpile, resourceId, maxQty, chosenQ);
  return { qty: taken, quality: chosenQ };
}

/**
 * Distributes resources from a source colony round-robin across all active,
 * non-disrupted outbound routes carrying the same resource whose destinations
 * have available capacity.
 */
function haulRoundRobinFromSource(
  state: GameState,
  route: TradeRoute,
  fromPlanet: Planet,
  maxQty: number,
): { qty: number; quality: ResourceQuality } {
  if (maxQty <= 0) return { qty: 0, quality: 'normal' };

  const eligible = state.routes.filter((r) => {
    if (!r.active || r.disrupted) return false;
    if (r.fromPlanetId !== fromPlanet.id || r.resourceId !== route.resourceId) {
      return false;
    }
    const dest = getLocationById(state, r.toPlanetId);
    if (!dest) return false;
    if ('biome' in dest) {
      if (dest.owner !== 'player') return false;
      const free = getColonyStorageCap(state, dest) - getCargoUsed(dest.stockpile);
      return free > 0;
    }
    return true;
  });

  if (eligible.length <= 1) {
    return haulRatedCargoFromPlanet(fromPlanet, route.resourceId, route.quality, maxQty);
  }

  if (!state.routeRoundRobin) {
    state.routeRoundRobin = {};
  }
  const rrKey = `${fromPlanet.id}:${route.resourceId}`;
  const cursor = (state.routeRoundRobin[rrKey] ?? 0) % eligible.length;
  const designated = eligible[cursor];

  if (designated && designated.id === route.id) {
    const haul = haulRatedCargoFromPlanet(
      fromPlanet,
      route.resourceId,
      route.quality,
      maxQty,
    );
    if (haul.qty > 0) {
      state.routeRoundRobin[rrKey] = (cursor + 1) % eligible.length;
    }
    return haul;
  }

  // Not this route's round-robin turn: reserve a batch for the designated route
  // and only allow hauling surplus stock so closer destinations cannot starve farther ones.
  const totalAvail = getResourceCount(fromPlanet.stockpile, route.resourceId);
  const reserve = maxQty;
  const surplus = Math.max(0, totalAvail - reserve);
  if (surplus <= 0) {
    return { qty: 0, quality: 'normal' };
  }
  return haulRatedCargoFromPlanet(
    fromPlanet,
    route.resourceId,
    route.quality,
    Math.min(maxQty, surplus),
  );
}

export function tickRoutes(
  state: GameState,
  dt: number,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const convoyTech = hasTechLocal(state, 'rel_convoys');
  const stealthTech = hasTechLocal(state, 'rel_stealth');
  const speedMult = convoyTech ? 1.5 : 1.0;
  const payoutMult = convoyTech ? 1.25 : 1.0;

  const computedSupplyBonus = new Map<string, number>();
  for (const route of state.routes) {
    if (!route.active || route.disrupted) continue;
    const fromLoc = getLocationById(state, route.fromPlanetId);
    const toLoc = getLocationById(state, route.toPlanetId);
    if (!fromLoc || !toLoc || !('biome' in fromLoc) || !('biome' in toLoc)) continue;
    if (fromLoc.owner !== 'player' || toLoc.owner !== 'player') continue;

    if (fromLoc.focus === 'harvesting' && toLoc.focus === 'refining') {
      computedSupplyBonus.set(
        toLoc.id,
        (computedSupplyBonus.get(toLoc.id) ?? 0) + 1.0,
      );
    } else if (
      (fromLoc.focus === 'harvesting' || fromLoc.focus === 'refining') &&
      toLoc.focus === 'science'
    ) {
      computedSupplyBonus.set(
        toLoc.id,
        (computedSupplyBonus.get(toLoc.id) ?? 0) + 1.0,
      );
    } else if (
      (fromLoc.focus === 'refining' || fromLoc.focus === 'harvesting' || fromLoc.focus === 'science') &&
      toLoc.focus === 'manufacturing'
    ) {
      computedSupplyBonus.set(
        toLoc.id,
        (computedSupplyBonus.get(toLoc.id) ?? 0) + 1.25,
      );
    }
  }

  for (const planet of state.planets) {
    const targetBonus = computedSupplyBonus.get(planet.id);
    if (targetBonus !== undefined) {
      planet.supplyBonus = Math.min(2, targetBonus);
    } else if (planet.supplyBonus > 0) {
      planet.supplyBonus = Math.max(0, planet.supplyBonus - 0.1 * dt);
    }
  }

  for (const route of state.routes) {
    if (!route.active) continue;

    if (route.disrupted) {
      route.disruptTimer += dt;
      const raidersLeft = state.enemies.some((e) => e.routeRaidId === route.id);
      if (!raidersLeft) {
        route.disrupted = false;
        route.disruptTimer = 0;
        const pos = getRouteCourierPos(state, route);
        emit({
          kind: 'info',
          text: '',
          sfx: 'trade',
          worldX: pos?.x,
          worldY: pos?.y,
        });
      }
      continue;
    }

    const fromLoc = getLocationById(state, route.fromPlanetId);
    const toLoc = getLocationById(state, route.toPlanetId);
    if (!fromLoc || !toLoc) continue;

    // Pause route if a colony endpoint is not owned by the player
    const fromIsPlanet = 'biome' in fromLoc;
    const toIsPlanet = 'biome' in toLoc;
    if (fromIsPlanet && fromLoc.owner !== 'player') continue;
    if (toIsPlanet && toLoc.owner !== 'player') continue;

    const dist = Math.max(220, Math.hypot(toLoc.x - fromLoc.x, toLoc.y - fromLoc.y));
    const speed = (155 * speedMult) / dist;
    route.courierProgress += route.courierDirection * speed * dt;

    if (route.courierProgress >= 1 || route.courierProgress <= 0) {
      const arrivedAtTarget = route.courierProgress >= 1;
      route.courierProgress = arrivedAtTarget ? 1 : 0;
      route.courierDirection = arrivedAtTarget ? -1 : 1;

      const owner = state.players[route.ownerId] ?? state.players[state.localPlayerId];
      if (!owner) continue;

      if (arrivedAtTarget && fromIsPlanet && toIsPlanet) {
        // Colony -> Colony transfer preserving quality & using round-robin distribution
        const destCap = getColonyStorageCap(state, toLoc);
        const freeSpace = Math.max(0, destCap - getCargoUsed(toLoc.stockpile));
        if (freeSpace > 0) {
          const haul = haulRoundRobinFromSource(
            state,
            route,
            fromLoc,
            Math.min(3, freeSpace),
          );
          if (haul.qty > 0) {
            addCargo(toLoc.stockpile, route.resourceId, haul.qty, haul.quality);
            route.totalGenerated += haul.qty;
          }
        }
      } else if (arrivedAtTarget && fromIsPlanet && !toIsPlanet) {
        // Colony -> Trade Station: haul cargo (round-robin) and sell at station's rated price
        const haul = haulRoundRobinFromSource(state, route, fromLoc, 2);
        if (haul.qty > 0) {
          const unitPrice = getResourcePrice(
            state,
            toLoc.id,
            route.resourceId,
            'sell',
            owner,
            haul.quality,
          );
          const payout = Math.round(unitPrice * haul.qty * payoutMult);
          owner.credits += payout;
          owner.stats.creditsEarned += payout;
          route.totalGenerated += payout;
        }
      }
    }
  }

  // Periodic route raid spawning (reduced frequency + probabilistic roll)
  const eligibleRoutes = state.routes.filter((r) => r.active && !r.disrupted);
  if (eligibleRoutes.length > 0) {
    state.raidCooldown -= dt;
    if (state.raidCooldown <= 0) {
      const disruptedCount = state.routes.filter((r) => r.disrupted).length;
      const raidCapReached = disruptedCount >= 1 && state.routes.length < 4;
      const raidChance = stealthTech ? 0.22 : 0.4;

      if (!raidCapReached && rng.next() < raidChance) {
        const scienceCount = state.planets.filter(
          (p) => p.owner === 'player' && p.focus === 'science',
        ).length;
        const baseCd = 115 + scienceCount * 15;
        state.raidCooldown = baseCd * (stealthTech ? 1.8 : 1.0);
        const targetRoute = rng.pick(eligibleRoutes);
        spawnRouteRaid(state, targetRoute, nextId, rng, emit);
      } else {
        state.raidCooldown = stealthTech ? 85 : 50;
      }
    }
  }
}
