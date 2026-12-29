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
  RouteKind,
  TradeRoute,
} from '../core/types';
import { getColonyStorageCap } from './colonies';
import { getLocationById, getResourcePrice } from './economy';
import { createEnemyShip, qualityForRing } from './enemyFactory';

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

export function getMaxRoutes(state: GameState): number {
  return BASE_MAX_ROUTES + (hasTechLocal(state, 'col_logistics') ? 2 : 0);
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
  kind: RouteKind,
  fromPlanetId: string,
  toPlanetId: string,
  resourceId: ResourceId,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
  quality?: ResourceQuality,
): boolean {
  if (fromPlanetId === toPlanetId) return false;
  if (state.routes.length >= getMaxRoutes(state)) return false;

  const fromLoc = getLocationById(state, fromPlanetId);
  const toLoc = getLocationById(state, toPlanetId);
  if (!fromLoc || !toLoc) return false;

  const isPlanet = (loc: typeof fromLoc): loc is Planet => 'biome' in loc;
  if (isPlanet(fromLoc) && (!fromLoc.probed || fromLoc.owner !== 'player')) {
    return false;
  }
  if (!isPlanet(fromLoc) && (kind === 'refining' || kind === 'manufacturing')) {
    return false;
  }

  if (kind === 'refining' || kind === 'manufacturing') {
    if (!isPlanet(toLoc) || !toLoc.probed || toLoc.owner !== 'player') {
      return false;
    }
  } else {
    // Trade routes connect an owned colony to a discovered Trade Space Station
    if (isPlanet(toLoc)) {
      if (!toLoc.probed) return false;
      if (toLoc.owner !== 'player' && toLoc.owner !== 'neutral') {
        return false;
      }
    } else if (!toLoc.discovered) {
      return false;
    }
  }

  const route: TradeRoute = {
    id: nextId('route'),
    ownerId: player.id,
    kind,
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
  const kindLabel =
    kind === 'trade' ? 'Trade' : kind === 'refining' ? 'Refining' : 'Manufacturing';
  emit({
    kind: 'colony',
    text: `${kindLabel} route established: ${fromLoc.name} → ${toLoc.name} (${RESOURCES[resourceId].short}).`,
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
    text: 'Logistics route decommissioned.',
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
    text: `Mercenary escort cleared route ambush (-${ESCORT_CLEAR_COST} CR). Convoy resumed.`,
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
    text: `Attacking ${freighter.name} between ${fromLoc.name} & ${toLoc.name}! Destroy to claim cargo.`,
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

  const protectedMsg = isRouteProtectedByDefenseShips(state, route)
    ? 'Colony defense ships scrambling to intercept!'
    : 'Clear raiders, hire escort, or upgrade planet defenses to Lv 3+ for escort ships.';

  emit({
    kind: 'alert',
    text: `Convoy ambushed between ${fromLoc.name} & ${toLoc.name}! ${protectedMsg}`,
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
          text: 'Route ambush cleared! Logistics convoy has resumed.',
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

    // Pause route if a colony endpoint defaulted to neutral
    const fromIsPlanet = 'biome' in fromLoc;
    const toIsPlanet = 'biome' in toLoc;
    if (fromIsPlanet && fromLoc.owner !== 'player') continue;
    if ((route.kind === 'refining' || route.kind === 'manufacturing') && toIsPlanet && toLoc.owner !== 'player') {
      continue;
    }

    const dist = Math.max(220, Math.hypot(toLoc.x - fromLoc.x, toLoc.y - fromLoc.y));
    const speed = (155 * speedMult) / dist;
    route.courierProgress += route.courierDirection * speed * dt;

    if (route.courierProgress >= 1 || route.courierProgress <= 0) {
      const arrivedAtTarget = route.courierProgress >= 1;
      route.courierProgress = arrivedAtTarget ? 1 : 0;
      route.courierDirection = arrivedAtTarget ? -1 : 1;

      const owner = state.players[route.ownerId] ?? state.players[state.localPlayerId];
      if (!owner) continue;

      const baseRes = RESOURCES[route.resourceId].basePrice;
      const distBonus = Math.round(dist * 0.028);
      const basePayout = baseRes * 1.1 + distBonus;

      if (arrivedAtTarget && fromIsPlanet && toIsPlanet && toLoc.focus === 'manufacturing') {
        // Sending resources to a Manufacturing planet holds ALL hauled resources in its vault!
        const vaultCap = getColonyStorageCap(state, toLoc);
        const freeSpace = Math.max(0, vaultCap - getCargoUsed(toLoc.stockpile));
        if (freeSpace > 0) {
          const haul = haulRatedCargoFromPlanet(
            fromLoc,
            route.resourceId,
            route.quality,
            Math.min(3, freeSpace),
          );
          if (haul.qty > 0) {
            addCargo(toLoc.stockpile, route.resourceId, haul.qty, haul.quality);
            route.totalGenerated += haul.qty;
          }
        }
      } else if (arrivedAtTarget && fromIsPlanet && toIsPlanet && toLoc.focus === 'refining') {
        // Harvesting -> Refining: physically move rated raw ores into Refining planet stockpile
        const destCap = getColonyStorageCap(state, toLoc);
        const freeSpace = Math.max(0, destCap - getCargoUsed(toLoc.stockpile));
        if (freeSpace > 0) {
          const haul = haulRatedCargoFromPlanet(
            fromLoc,
            route.resourceId,
            route.quality,
            Math.min(3, freeSpace),
          );
          if (haul.qty > 0) {
            addCargo(toLoc.stockpile, route.resourceId, haul.qty, haul.quality);
            route.totalGenerated += haul.qty;
          }
        }
      } else if (route.kind === 'trade') {
        // Trade route: haul cargo from colony to Trade Station and sell at station's rated price
        if (arrivedAtTarget && fromIsPlanet && !toIsPlanet) {
          const haul = haulRatedCargoFromPlanet(fromLoc, route.resourceId, route.quality, 2);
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
          } else {
            const fallback = Math.round(basePayout * 0.45 * payoutMult);
            owner.credits += fallback;
            owner.stats.creditsEarned += fallback;
            route.totalGenerated += fallback;
          }
        } else {
          const payout = Math.round(basePayout * 0.55 * payoutMult);
          owner.credits += payout;
          owner.stats.creditsEarned += payout;
          route.totalGenerated += payout;
        }
      } else if (arrivedAtTarget && fromIsPlanet && toIsPlanet) {
        // Generic colony-to-colony transfer preserving quality
        const destCap = getColonyStorageCap(state, toLoc);
        const freeSpace = Math.max(0, destCap - getCargoUsed(toLoc.stockpile));
        if (freeSpace > 0) {
          const haul = haulRatedCargoFromPlanet(
            fromLoc,
            route.resourceId,
            route.quality,
            Math.min(2, freeSpace),
          );
          if (haul.qty > 0) {
            addCargo(toLoc.stockpile, route.resourceId, haul.qty, haul.quality);
            route.totalGenerated += haul.qty;
          }
        }
      }
    }
  }

  // Periodic route raid spawning
  const eligibleRoutes = state.routes.filter((r) => r.active && !r.disrupted);
  if (eligibleRoutes.length > 0) {
    state.raidCooldown -= dt;
    if (state.raidCooldown <= 0) {
      const scienceCount = state.planets.filter(
        (p) => p.owner === 'player' && p.focus === 'science',
      ).length;
      const baseCd = 54 + scienceCount * 8;
      state.raidCooldown = baseCd * (stealthTech ? 1.8 : 1.0);
      const targetRoute = rng.pick(eligibleRoutes);
      spawnRouteRaid(state, targetRoute, nextId, rng, emit);
    }
  }
}
