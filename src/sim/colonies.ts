import {
  addCargo,
  COLONY_STORAGE_CAP,
  COLONY_UPKEEP_INTERVAL,
  getCargoUsed,
  getResourceCount,
  highestQualityAvailable,
  isRatedResource,
  MANUFACTURING_BOX_SPECS,
  minQuality,
  PLANET_DEFENSE_LEVELS,
  PROBE_COST,
  QUALITY_META,
  QUALITY_ORDER,
  QUALITY_RANK,
  RARITY_META,
  RAW_RESOURCES,
  REFINING_MAX_QUALITY,
  removeCargo,
  RESOURCES,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  ColonyFocus,
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  RawResourceId,
  ResourceId,
  ResourceQuality,
  ShipPart,
} from '../core/types';
import { createDefenseShip, spawnPlanetMines } from './enemyFactory';
import { revealFogAt } from './galaxyGen';
import {
  applyEquipmentUpgrade,
  computeShipStats,
  generateLootBoxPart,
  generateShipPart,
  getEquipmentUpgradeSpec,
} from './lootGen';
import { onPlanetCapturedForQuest, onPlanetProbedForQuest } from './quests';

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

function getLocalPlayer(state: GameState): PlayerShip | undefined {
  return state.players[state.localPlayerId] ?? Object.values(state.players)[0];
}

function computePlanetMaxDefenseHp(state: GameState, planet: Planet): number {
  const defMult = hasTechLocal(state, 'col_defense') ? 1.6 : 1.0;
  const bonusHp = PLANET_DEFENSE_LEVELS[planet.defenseLevel ?? 0]?.bonusHp ?? 0;
  return Math.round(
    (100 + planet.ring * 45 + (planet.colonyTier - 1) * 70 + bonusHp) * defMult,
  );
}

export function getProbeCost(): number {
  return PROBE_COST;
}

export function getBestDepositResource(planet: Planet): RawResourceId {
  let best: RawResourceId = 'silica';
  let bestScore = -1;
  for (const r of RAW_RESOURCES) {
    const dep = planet.deposits[r];
    if (!dep) continue;
    const score = dep.probability + QUALITY_RANK[dep.purity] * 0.35;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

export function getColonyStorageCap(state: GameState, planet: Planet): number {
  const base = COLONY_STORAGE_CAP[planet.colonyTier] ?? 30;
  if (planet.focus === 'manufacturing') {
    const mfgMult = hasTechLocal(state, 'col_manufacturing') ? 2.5 : 2.0;
    return Math.round(base * mfgMult);
  }
  return base;
}

export function getColonyUpkeepCost(planet: Planet): number {
  const tierCost = (planet.colonyTier - 1) * 7;
  const defCost = (planet.defenseLevel ?? 0) * 5;
  return 8 + tierCost + defCost;
}

export function getTotalFleetUpkeep(state: GameState): number {
  let total = 0;
  for (const p of state.planets) {
    if (p.owner === 'player') {
      total += getColonyUpkeepCost(p);
    }
  }
  return total;
}

export function getRefiningMaxQuality(planet: Planet): ResourceQuality {
  return REFINING_MAX_QUALITY[planet.colonyTier] ?? 'low';
}

export function getColonizeCost(planet: Planet): { credits: number; alloys: number } {
  const baseCredits = 120 + (planet.ring - 1) * 90;
  const baseAlloys = planet.ring >= 2 ? (planet.ring - 1) * 3 : 0;
  return {
    credits: Math.round(baseCredits),
    alloys: Math.max(0, Math.round(baseAlloys)),
  };
}

export function getUpgradeColonyCost(planet: Planet): {
  credits: number;
  alloys: number;
  relics: number;
} {
  if (planet.colonyTier <= 1) {
    return { credits: 240, alloys: 4, relics: 2 };
  }
  return { credits: 480, alloys: 8, relics: 5 };
}

export function getPlanetDefenseUpgradeCost(planet: Planet): {
  credits: number;
  alloys: number;
  relics: number;
  nextLevel: number;
  label: string;
} {
  const nextLevel = Math.min(4, (planet.defenseLevel ?? 0) + 1);
  const spec = PLANET_DEFENSE_LEVELS[nextLevel] ?? PLANET_DEFENSE_LEVELS[4];
  const alloys = nextLevel === 1 && planet.ring === 1 ? 0 : spec.alloys;
  return {
    credits: spec.credits,
    alloys,
    relics: spec.relics,
    nextLevel,
    label: spec.label,
  };
}

export function getCombinedResourceTotal(
  planet: Planet,
  player: PlayerShip,
  id: ResourceId,
  quality?: ResourceQuality,
): number {
  return (
    getResourceCount(planet.stockpile, id, quality) +
    getResourceCount(player.cargo, id, quality)
  );
}

export function getCombinedRawTotalByQuality(
  planet: Planet,
  player: PlayerShip,
  quality: ResourceQuality,
): number {
  let total = 0;
  for (const r of RAW_RESOURCES) {
    total += getCombinedResourceTotal(planet, player, r, quality);
  }
  return total;
}

function consumeCombinedResource(
  planet: Planet,
  player: PlayerShip,
  id: ResourceId,
  amount: number,
  quality?: ResourceQuality,
): boolean {
  if (amount <= 0) return true;
  if (getCombinedResourceTotal(planet, player, id, quality) < amount) return false;
  const fromVault = removeCargo(planet.stockpile, id, amount, quality);
  const rem = amount - fromVault;
  if (rem > 0) {
    removeCargo(player.cargo, id, rem, quality);
  }
  return true;
}

function consumeCombinedRawByQuality(
  planet: Planet,
  player: PlayerShip,
  quality: ResourceQuality,
  amount: number,
): boolean {
  if (amount <= 0) return true;
  if (getCombinedRawTotalByQuality(planet, player, quality) < amount) return false;

  let rem = amount;
  // Vault first
  for (const r of RAW_RESOURCES) {
    if (rem <= 0) break;
    const taken = removeCargo(planet.stockpile, r, rem, quality);
    rem -= taken;
  }
  // Then player cargo
  for (const r of RAW_RESOURCES) {
    if (rem <= 0) break;
    const taken = removeCargo(player.cargo, r, rem, quality);
    rem -= taken;
  }
  return rem <= 0;
}

export function launchProbe(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.probed) return false;

  const alreadyFlying = state.probes.some(
    (pr) => pr.targetPlanetId === planetId && pr.playerId === player.id,
  );
  if (alreadyFlying) return false;

  const cost = getProbeCost();
  if (player.credits < cost) return false;

  player.credits -= cost;
  state.probes.push({
    id: nextId('probe'),
    playerId: player.id,
    targetPlanetId: planet.id,
    x: player.x,
    y: player.y,
    startX: player.x,
    startY: player.y,
    progress: 0,
  });

  emit({
    kind: 'info',
    text: `Survey probe launched toward ${planet.name} (-${cost} CR).`,
    sfx: 'probe',
    worldX: player.x,
    worldY: player.y,
  });
  return true;
}

export function tickProbes(
  state: GameState,
  dt: number,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const remaining: typeof state.probes = [];

  for (const probe of state.probes) {
    const planet = state.planets.find((p) => p.id === probe.targetPlanetId);
    if (!planet) continue;

    const totalDist = Math.max(
      120,
      Math.hypot(planet.x - probe.startX, planet.y - probe.startY),
    );
    const probeSpeed = 680;
    probe.progress = Math.min(1, probe.progress + (probeSpeed / totalDist) * dt);
    probe.x = probe.startX + (planet.x - probe.startX) * probe.progress;
    probe.y = probe.startY + (planet.y - probe.startY) * probe.progress;

    if (probe.progress >= 1) {
      planet.probed = true;
      planet.discovered = true;
      const wideProbes = hasTechLocal(state, 'ship_probes');
      revealFogAt(state, planet.x, planet.y, wideProbes ? 700 : 460);

      const player = state.players[probe.playerId] ?? getLocalPlayer(state);
      if (player) {
        const rpGain = 12 + planet.ring * 4 + (wideProbes ? 15 : 0);
        player.researchPoints += rpGain;

        emit({
          kind: 'colony',
          text: `${planet.name} surveyed (+${rpGain} RP).`,
          sfx: 'probe',
          worldX: planet.x,
          worldY: planet.y,
        });

        onPlanetProbedForQuest(state, planet, emit);

        if (planet.hasRuins && !planet.ruinsClaimed) {
          planet.ruinsClaimed = true;
          const bonusCredits = 65 + planet.ring * 40;
          player.credits += bonusCredits;
          player.stats.creditsEarned += bonusCredits;
          const part = generateShipPart(rng, nextId('part'), planet.ring, 0.25);
          player.inventory.push(part);
          emit({
            kind: 'loot',
            text: `Ancient ruins uncovered on ${planet.name}! +${bonusCredits} CR & ${part.name}`,
            sfx: 'loot',
            worldX: planet.x,
            worldY: planet.y,
          });
        }
      }
    } else {
      remaining.push(probe);
    }
  }

  state.probes = remaining;
}

function finalizeColonize(
  state: GameState,
  player: PlayerShip,
  planet: Planet,
  focus: ColonyFocus,
  harvestResource: RawResourceId | undefined,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  planet.owner = 'player';
  planet.focus = focus;
  planet.harvestResource = harvestResource ?? getBestDepositResource(planet);
  planet.colonyTier = 1;
  planet.defenseLevel = 0;
  planet.mineReplenishTimer = 0;
  planet.defenseShipRespawnTimer = 0;
  planet.upkeepTimer = 0;
  planet.debt = 0;

  state.mines = (state.mines ?? []).filter(
    (m) => m.planetId !== planet.id || m.owner === 'player',
  );

  const maxDef = computePlanetMaxDefenseHp(state, planet);
  planet.maxDefenseHp = maxDef;
  planet.defenseHp = maxDef;
  planet.discovered = true;
  planet.probed = true;

  player.stats.planetsColonized += 1;
  const stats = computeShipStats(player, state.unlockedTechs);
  revealFogAt(state, planet.x, planet.y, stats.scanRadius);

  emit({
    kind: 'colony',
    text: `${planet.name} colonized (${focus.toUpperCase()})!`,
    sfx: 'probe',
    worldX: planet.x,
    worldY: planet.y,
  });

  onPlanetCapturedForQuest(state, planet, emit);
  checkVictory(state, emit);
}

export function colonizePlanet(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  focus: ColonyFocus,
  harvestResource: RawResourceId | undefined,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !planet.probed || planet.owner === 'player') return false;
  if (planet.debt > 0) return false; // Must use pay_colony_debt to restart defaulted colony
  if (planet.owner !== 'neutral' && planet.defenseHp > 0) return false;

  const cost = getColonizeCost(planet);
  if (player.credits < cost.credits) return false;
  if (getResourceCount(player.cargo, 'alloys') < cost.alloys) return false;

  player.credits -= cost.credits;
  removeCargo(player.cargo, 'alloys', cost.alloys);
  finalizeColonize(state, player, planet, focus, harvestResource, emit);
  return true;
}

export function payColonyDebt(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'neutral' || planet.debt <= 0) return false;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return false;
  if (player.credits < planet.debt) return false;

  const paid = planet.debt;
  player.credits -= paid;
  planet.debt = 0;
  planet.owner = 'player';
  planet.upkeepTimer = 0;
  planet.defenseShipRespawnTimer = 0;
  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  emit({
    kind: 'colony',
    text: `Paid ${paid} CR debt — ${planet.name} colony restarted!`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  checkVictory(state, emit);
  return true;
}

export function setColonyFocus(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  focus: ColonyFocus,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || player.faction !== 'player') return false;
  if (planet.focus === focus) return true;

  planet.focus = focus;
  emit({
    kind: 'colony',
    text: `${planet.name} shifted focus to ${focus}.`,
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function setHarvestResource(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  resourceId: RawResourceId,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || player.faction !== 'player') return false;
  if (!RAW_RESOURCES.includes(resourceId)) return false;

  planet.harvestResource = resourceId;
  const dep = planet.deposits[resourceId];
  emit({
    kind: 'colony',
    text: `${planet.name} now harvesting ${RESOURCES[resourceId].name} (${QUALITY_META[dep.purity].label} purity).`,
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function upgradeColony(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.colonyTier >= 3) {
    return false;
  }

  const cost = getUpgradeColonyCost(planet);
  if (player.credits < cost.credits) return false;
  if (getCombinedResourceTotal(planet, player, 'alloys') < cost.alloys) return false;
  if (getCombinedResourceTotal(planet, player, 'relics') < cost.relics) return false;

  player.credits -= cost.credits;
  consumeCombinedResource(planet, player, 'alloys', cost.alloys);
  consumeCombinedResource(planet, player, 'relics', cost.relics);
  planet.colonyTier += 1;

  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  emit({
    kind: 'colony',
    text: `${planet.name} upgraded to Colony Level ${planet.colonyTier}! (Storage Cap: ${getColonyStorageCap(state, planet)})`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function upgradePlanetDefense(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || (planet.defenseLevel ?? 0) >= 4) {
    return false;
  }

  const cost = getPlanetDefenseUpgradeCost(planet);
  if (player.credits < cost.credits) return false;
  if (getCombinedResourceTotal(planet, player, 'alloys') < cost.alloys) return false;
  if (getCombinedResourceTotal(planet, player, 'relics') < cost.relics) return false;

  player.credits -= cost.credits;
  consumeCombinedResource(planet, player, 'alloys', cost.alloys);
  consumeCombinedResource(planet, player, 'relics', cost.relics);
  planet.defenseLevel = (planet.defenseLevel ?? 0) + 1;

  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  const spec = PLANET_DEFENSE_LEVELS[planet.defenseLevel];
  if (spec?.deploysFriendlyMines) {
    state.mines = (state.mines ?? []).filter(
      (m) => m.planetId !== planet.id || m.owner === 'player',
    );
    const existingFriendly = state.mines.filter(
      (m) => m.planetId === planet.id && m.owner === 'player',
    ).length;
    const needed = Math.max(0, 4 - existingFriendly);
    if (needed > 0) {
      spawnPlanetMines(state, planet, 'player', needed, rng, nextId);
    }
  }

  // Immediately launch newly unlocked defense spaceships
  if (spec && spec.defenseShips > 0) {
    const existingShips = state.enemies.filter(
      (e) => e.kind === 'defense_ship' && e.homePlanetId === planet.id && e.hp > 0,
    ).length;
    const toSpawn = Math.max(0, spec.defenseShips - existingShips);
    const hasDefTech = hasTechLocal(state, 'col_defense');
    for (let i = 0; i < toSpawn; i++) {
      state.enemies.push(
        createDefenseShip(
          planet,
          state.playerFaction.name,
          nextId,
          existingShips + i,
          hasDefTech,
        ),
      );
    }
  }

  emit({
    kind: 'colony',
    text: `${planet.name} defenses upgraded: ${spec?.label ?? cost.label} (Lv ${planet.defenseLevel}/4)!`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function extractColonyCargo(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): number {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player') return 0;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return 0;

  const stats = computeShipStats(player, state.unlockedTechs);
  let moved = 0;

  // Transfer highest quality rated resources first, then relics & contraband
  for (const res of [...RAW_RESOURCES, 'alloys'] as const) {
    for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
      const avail = getResourceCount(planet.stockpile, res, q);
      if (avail <= 0) continue;
      const space = Math.max(0, stats.cargoCapacity - getCargoUsed(player.cargo));
      if (space <= 0) break;
      const take = Math.min(avail, space);
      removeCargo(planet.stockpile, res, take, q);
      addCargo(player.cargo, res, take, q);
      moved += take;
    }
  }

  for (const unrated of ['relics', 'contraband'] as const) {
    const avail = getResourceCount(planet.stockpile, unrated);
    if (avail <= 0) continue;
    const space = Math.max(0, stats.cargoCapacity - getCargoUsed(player.cargo));
    if (space <= 0) break;
    const take = Math.min(avail, space);
    removeCargo(planet.stockpile, unrated, take);
    addCargo(player.cargo, unrated, take);
    moved += take;
  }

  if (moved > 0) {
    if ((planet.defenseLevel ?? 0) === 0) {
      player.mercenaryHeat = Math.min(0.75, player.mercenaryHeat + Math.min(0.25, moved * 0.03));
    }
    emit({
      kind: 'info',
      text: `Extracted ${moved} resource${moved > 1 ? 's' : ''} from ${planet.name} into cargo hold.`,
      sfx: 'extract',
      worldX: planet.x,
      worldY: planet.y,
    });
  }
  return moved;
}

export function depositColonyCargo(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  resourceId: ResourceId,
  quality: ResourceQuality | undefined,
  amount: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): number {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || amount <= 0) return 0;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return 0;

  const cap = getColonyStorageCap(state, planet);
  const space = Math.max(0, cap - getCargoUsed(planet.stockpile));
  if (space <= 0) return 0;

  const resolvedQ = isRatedResource(resourceId) ? (quality ?? 'normal') : undefined;
  const held = getResourceCount(player.cargo, resourceId, resolvedQ);
  const qty = Math.min(held, space, Math.floor(amount));
  if (qty <= 0) return 0;

  removeCargo(player.cargo, resourceId, qty, resolvedQ);
  addCargo(planet.stockpile, resourceId, qty, resolvedQ ?? 'normal');

  const qTag = resolvedQ ? ` [${QUALITY_META[resolvedQ].short}]` : '';
  emit({
    kind: 'info',
    text: `Deposited ${qty} ${RESOURCES[resourceId].short}${qTag} into ${planet.name} vault.`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return qty;
}

export function craftEquipmentBox(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  quality: ResourceQuality,
  useQuantumRelic: boolean,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): ShipPart | null {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.focus !== 'manufacturing') {
    return null;
  }

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return null;

  const spec = MANUFACTURING_BOX_SPECS[quality];
  const relicCost = useQuantumRelic ? spec.relicCost : 0;

  if (getCombinedRawTotalByQuality(planet, player, quality) < spec.baseCost) {
    return null;
  }
  if (getCombinedResourceTotal(planet, player, 'alloys', quality) < spec.alloyCost) {
    return null;
  }
  if (relicCost > 0 && getCombinedResourceTotal(planet, player, 'relics') < relicCost) {
    return null;
  }

  consumeCombinedRawByQuality(planet, player, quality, spec.baseCost);
  consumeCombinedResource(planet, player, 'alloys', spec.alloyCost, quality);
  if (relicCost > 0) {
    consumeCombinedResource(planet, player, 'relics', relicCost);
  }

  const hasPrecision = hasTechLocal(state, 'col_manufacturing');
  const part = generateLootBoxPart(
    rng,
    nextId('part'),
    planet.colonyTier,
    quality,
    useQuantumRelic,
    hasPrecision,
  );
  player.inventory.push(part);

  emit({
    kind: 'loot',
    text: `Manufactured ${spec.label}: received ${part.name} (${RARITY_META[part.rarity].name})!`,
    sfx: 'loot',
    worldX: planet.x,
    worldY: planet.y,
  });

  return part;
}

export function upgradeEquipmentAtColony(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  partId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || planet.focus !== 'manufacturing') {
    return false;
  }

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return false;

  // Locate part in equipped loadout OR inventory
  let targetPart: ShipPart | null = null;
  for (const arr of Object.values(player.loadout) as Array<Array<ShipPart | null>>) {
    const found = arr.find((p: ShipPart | null) => p?.id === partId);
    if (found) {
      targetPart = found;
      break;
    }
  }
  if (!targetPart) {
    targetPart = player.inventory.find((p) => p.id === partId) ?? null;
  }
  if (!targetPart) return false;

  const spec = getEquipmentUpgradeSpec(targetPart);
  if (!spec.canUpgrade) return false;

  if (player.credits < spec.credits) return false;
  if (getCombinedResourceTotal(planet, player, 'alloys') < spec.alloys) return false;
  if (getCombinedResourceTotal(planet, player, 'relics') < spec.relics) return false;

  player.credits -= spec.credits;
  consumeCombinedResource(planet, player, 'alloys', spec.alloys);
  consumeCombinedResource(planet, player, 'relics', spec.relics);

  applyEquipmentUpgrade(targetPart);

  const stats = computeShipStats(player, state.unlockedTechs);
  player.hp = Math.min(stats.maxHp, player.hp);
  player.shield = Math.min(stats.maxShield, player.shield);
  player.fuel = Math.min(stats.fuelMax, player.fuel);

  emit({
    kind: 'loot',
    text: `Upgraded ${targetPart.name} (${RARITY_META[targetPart.rarity].name}) at ${planet.name}!`,
    sfx: 'loot',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function tickColonies(
  state: GameState,
  dt: number,
  nextId: (p: string) => string,
  rng: SeededRng,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const drillsMult = hasTechLocal(state, 'col_drills') ? 1.35 : 1.0;
  const refiningTechMult = hasTechLocal(state, 'col_refining') ? 1.4 : 1.0;
  const hasDefenseTech = hasTechLocal(state, 'col_defense');
  const ownerPlayer = getLocalPlayer(state);
  if (!ownerPlayer) return;

  for (const planet of state.planets) {
    if (planet.owner !== 'player') continue;

    // 1. Continuous credit upkeep collection
    planet.upkeepTimer = (planet.upkeepTimer ?? 0) + dt;
    if (planet.upkeepTimer >= COLONY_UPKEEP_INTERVAL) {
      planet.upkeepTimer -= COLONY_UPKEEP_INTERVAL;
      const upkeep = getColonyUpkeepCost(planet);
      if (ownerPlayer.credits >= upkeep) {
        ownerPlayer.credits -= upkeep;
      } else {
        // Defaulted: stop collecting, become neutral with debt (upgrades & stored cargo stay frozen)
        planet.owner = 'neutral';
        planet.debt = Math.round(upkeep * 3);
        planet.upkeepTimer = 0;
        // Despawn friendly defense ships tied to this defaulted planet
        state.enemies = state.enemies.filter(
          (e) => !(e.kind === 'defense_ship' && e.homePlanetId === planet.id),
        );
        emit({
          kind: 'alert',
          text: `${planet.name} upkeep defaulted (-${upkeep} CR)! Colony went neutral — pay ${planet.debt} CR debt to restart.`,
          sfx: 'alert',
          worldX: planet.x,
          worldY: planet.y,
        });
        continue;
      }
    }

    // 2. Slow defense HP regen
    if (planet.defenseHp < planet.maxDefenseHp) {
      planet.defenseHp = Math.min(planet.maxDefenseHp, planet.defenseHp + 2.5 * dt);
    }

    // 3. Maintain Planetary Defense Spaceships (Lv 3 = 1 ship, Lv 4 = 2 ships)
    const defSpec = PLANET_DEFENSE_LEVELS[planet.defenseLevel ?? 0];
    if (defSpec && defSpec.defenseShips > 0) {
      const liveDefShips = state.enemies.filter(
        (e) => e.kind === 'defense_ship' && e.homePlanetId === planet.id && e.hp > 0,
      ).length;
      if (liveDefShips < defSpec.defenseShips) {
        planet.defenseShipRespawnTimer = (planet.defenseShipRespawnTimer ?? 0) + dt;
        if (planet.defenseShipRespawnTimer >= 25) {
          planet.defenseShipRespawnTimer = 0;
          state.enemies.push(
            createDefenseShip(
              planet,
              state.playerFaction.name,
              nextId,
              liveDefShips,
              hasDefenseTech,
            ),
          );
          emit({
            kind: 'colony',
            text: `${planet.name} launched a replacement Defense Ship.`,
            worldX: planet.x,
            worldY: planet.y,
          });
        }
      } else {
        planet.defenseShipRespawnTimer = 0;
      }
    }

    // 4. Colony production (strictly halts when storage cap is reached!)
    const storageCap = getColonyStorageCap(state, planet);
    const currentUsed = getCargoUsed(planet.stockpile);
    if (currentUsed >= storageCap) {
      continue;
    }

    planet.productionTimer += dt;
    if (planet.productionTimer < 4.0) continue;
    planet.productionTimer -= 4.0;

    const freeSpace = Math.max(0, storageCap - getCargoUsed(planet.stockpile));
    if (freeSpace <= 0) continue;

    const tierMult = 1 + (planet.colonyTier - 1) * 0.55;

    if (planet.focus === 'harvesting') {
      const chosenRes = planet.harvestResource ?? getBestDepositResource(planet);
      const deposit = planet.deposits[chosenRes] ?? {
        probability: 0.5,
        purity: 'low' as ResourceQuality,
      };
      const effectiveProb = Math.min(
        0.98,
        deposit.probability * (hasTechLocal(state, 'col_drills') ? 1.18 : 1.0) +
          (planet.colonyTier - 1) * 0.08,
      );
      if (rng.next() <= effectiveProb) {
        const rawGain = Math.max(
          1,
          Math.round(1.4 * tierMult * drillsMult),
        );
        const addAmt = Math.min(freeSpace, rawGain);
        addCargo(planet.stockpile, chosenRes, addAmt, deposit.purity);
      }
    } else if (planet.focus === 'refining') {
      const maxQ = getRefiningMaxQuality(planet);
      // Try to consume 2 base resources from stockpile, preferring highest quality <= maxQ
      let chosenInputQuality: ResourceQuality | null = null;
      let consumed = 0;

      // Pick best quality present across all base resources
      for (const q of [...QUALITY_ORDER].reverse()) {
        if (QUALITY_RANK[q] > QUALITY_RANK[maxQ]) continue;
        const availAtQ = RAW_RESOURCES.reduce(
          (sum, r) => sum + getResourceCount(planet.stockpile, r, q),
          0,
        );
        if (availAtQ >= 2) {
          chosenInputQuality = q;
          break;
        }
      }

      if (!chosenInputQuality) {
        // Also check any base resource regardless of quality (output still capped at maxQ)
        for (const r of RAW_RESOURCES) {
          const q = highestQualityAvailable(planet.stockpile, r, maxQ);
          if (q) {
            chosenInputQuality = q;
            break;
          }
        }
      }

      if (chosenInputQuality) {
        for (const r of RAW_RESOURCES) {
          if (consumed >= 2) break;
          const taken = removeCargo(
            planet.stockpile,
            r,
            2 - consumed,
            chosenInputQuality,
          );
          consumed += taken;
        }
        // Top up from any other quality if needed
        for (const r of RAW_RESOURCES) {
          if (consumed >= 2) break;
          const taken = removeCargo(planet.stockpile, r, 2 - consumed);
          consumed += taken;
        }
      }

      if (consumed > 0 && chosenInputQuality) {
        const outQuality = minQuality(chosenInputQuality, maxQ);
        const supplyMult = 1 + planet.supplyBonus * 0.4;
        const gain = Math.min(
          freeSpace + consumed,
          Math.max(1, Math.round(1.2 * tierMult * refiningTechMult * supplyMult)),
        );
        const spaceNow = Math.max(0, storageCap - getCargoUsed(planet.stockpile));
        addCargo(planet.stockpile, 'alloys', Math.min(spaceNow, gain), outQuality);
      } else {
        // Slow trace-ore fallback every 2nd cycle so Lv 1 refining never deadlocks, always Low quality
        planet.refiningCycleCount = (planet.refiningCycleCount ?? 0) + 1;
        if (planet.refiningCycleCount >= 2) {
          planet.refiningCycleCount = 0;
          addCargo(planet.stockpile, 'alloys', Math.min(freeSpace, 1), 'low');
        }
      }
    } else if (planet.focus === 'science') {
      // Science colonies synthesize Quantum Relics into storage (stops when full)
      const relicChance = Math.min(
        0.95,
        (0.35 + (planet.colonyTier - 1) * 0.22) * refiningTechMult,
      );
      if (rng.next() < relicChance) {
        const amount = planet.colonyTier >= 3 && rng.next() < 0.35 ? 2 : 1;
        addCargo(planet.stockpile, 'relics', Math.min(freeSpace, amount));
      }
    }
    // Manufacturing colonies hold resources in their vault for player-crafted Loot Boxes & Gear Upgrades
  }
}

export function checkVictory(
  state: GameState,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (state.victoryAchieved) return;
  const local = getLocalPlayer(state);
  if (!local) return;

  const allOwned =
    state.planets.length > 0 &&
    state.planets.every((p) => p.owner === 'player');
  if (allOwned) {
    state.victoryAchieved = true;
    emit({
      kind: 'colony',
      text: `All ${state.planets.length} worlds united under ${state.playerFaction.name}!`,
      sfx: 'victory',
      worldX: local.x,
      worldY: local.y,
    });
  }
}
