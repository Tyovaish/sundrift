import {
  addCargo,
  COLONY_STORAGE_CAP,
  FOCUS_SWITCH_BASE_COST,
  getCargoUsed,
  getPlayerCargoUsed,
  getResourceCount,
  getResourceCountAtLeastQuality,
  HARVEST_SLOTS_BY_TIER,
  isRatedResource,
  listCargoEntries,
  MANUFACTURING_BOX_SPECS,
  MANUFACTURING_CRATE_SLOTS,
  MANUFACTURING_MAX_QUALITY,
  PLANET_DEFENSE_LEVELS,
  PROBE_COST,
  QUALITY_META,
  QUALITY_ORDER,
  QUALITY_RANK,
  RAW_RESOURCES,
  REFINING_ALLOY_RECIPES,
  REFINING_MAX_QUALITY,
  removeCargo,
  RESOURCES,
  SCIENCE_RELIC_SYNTHESIS_RECIPES,
  upgradeQualityStep,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  CargoEntry,
  CargoManifest,
  ColonyFocus,
  GameEvent,
  GameState,
  PartSlotType,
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
  computeShipStats,
  generateLootBoxPart,
  generateShipPart,
} from './lootGen';
import {
  advanceScienceColonyResearch,
  getAvailableTechs,
} from './techTree';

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
    const score =
      dep.ratePerSec + QUALITY_RANK[dep.quality] * 0.16 + dep.purityRating * 0.12;
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

export function getMaxHarvestSlots(planet: Planet): number {
  return HARVEST_SLOTS_BY_TIER[planet.colonyTier] ?? 1;
}

export function getFocusSwitchCost(planet: Planet): number {
  return FOCUS_SWITCH_BASE_COST + planet.ring * 75;
}

export function getColonyStorageCap(state: GameState, planet: Planet): number {
  const base = COLONY_STORAGE_CAP[planet.colonyTier] ?? 30;
  if (planet.focus === 'manufacturing') {
    const mfgMult = hasTechLocal(state, 'col_manufacturing') ? 2.5 : 2.0;
    return Math.round(base * mfgMult);
  }
  return base;
}

export function getEffectiveHarvestQuality(
  planet: Planet,
  resourceId: RawResourceId,
): ResourceQuality {
  return planet.deposits[resourceId]?.quality ?? 'low';
}

export function getEffectiveHarvestRatePerSec(
  state: GameState,
  planet: Planet,
  resourceId: RawResourceId,
): number {
  const dep = planet.deposits[resourceId];
  const baseRate = dep?.ratePerSec ?? 0.12;
  const tierMult = 1 + (planet.colonyTier - 1) * 0.55;
  const drillsMult = hasTechLocal(state, 'col_drills') ? 1.35 : 1.0;
  return Number((baseRate * tierMult * drillsMult).toFixed(2));
}

export function getRefiningMaxQuality(planet: Planet): ResourceQuality {
  return REFINING_MAX_QUALITY[planet.colonyTier] ?? 'low';
}

export function getManufacturingMaxQuality(planet: Planet): ResourceQuality {
  return MANUFACTURING_MAX_QUALITY[planet.colonyTier] ?? 'low';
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

export function getCombinedResourceTotalAtLeastQuality(
  planet: Planet,
  player: PlayerShip,
  id: ResourceId,
  minQuality?: ResourceQuality,
): number {
  return (
    getResourceCountAtLeastQuality(planet.stockpile, id, minQuality) +
    getResourceCountAtLeastQuality(player.cargo, id, minQuality)
  );
}

function consumeCombinedResource(
  planet: Planet,
  player: PlayerShip,
  id: ResourceId,
  amount: number,
  quality?: ResourceQuality,
  minQuality?: ResourceQuality,
): boolean {
  if (amount <= 0) return true;
  const avail = quality
    ? getCombinedResourceTotal(planet, player, id, quality)
    : getCombinedResourceTotalAtLeastQuality(planet, player, id, minQuality);
  if (avail < amount) return false;

  const fromVault = removeCargo(planet.stockpile, id, amount, quality, minQuality);
  const rem = amount - fromVault;
  if (rem > 0) {
    removeCargo(player.cargo, id, rem, quality, minQuality);
  }
  return true;
}

export interface CrateIngredientCost {
  id: RawResourceId;
  amount: number;
}

export function getCrateIngredientCosts(
  slot: PartSlotType,
  quality: ResourceQuality,
): {
  baseCosts: CrateIngredientCost[];
  alloyCost: number;
  relicCost: number;
  minColonyTier: number;
} {
  const boxSpec = MANUFACTURING_BOX_SPECS[quality];
  const slotSpec = MANUFACTURING_CRATE_SLOTS[slot];
  const baseCosts: CrateIngredientCost[] = [];
  let allocated = 0;

  for (let i = 0; i < slotSpec.baseIngredients.length; i++) {
    const ing = slotSpec.baseIngredients[i];
    const isLast = i === slotSpec.baseIngredients.length - 1;
    const amt = isLast
      ? Math.max(1, boxSpec.baseCost - allocated)
      : Math.max(1, Math.round(boxSpec.baseCost * ing.share));
    allocated += amt;
    baseCosts.push({ id: ing.id, amount: amt });
  }

  return {
    baseCosts,
    alloyCost: boxSpec.alloyCost,
    relicCost: boxSpec.relicCost,
    minColonyTier: boxSpec.minColonyTier,
  };
}

export function getRefiningReadiness(
  planet: Planet,
): {
  readyQuality: ResourceQuality | null;
  availableAtMax: number;
  requiredAtMax: number;
  distinctTypesAtMax: number;
} {
  const maxQ = getRefiningMaxQuality(planet);
  const maxRank = QUALITY_RANK[maxQ];

  let readyQuality: ResourceQuality | null = null;
  for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
    if (QUALITY_RANK[q] > maxRank) continue;
    const recipe = REFINING_ALLOY_RECIPES[q];
    let total = 0;
    for (const r of RAW_RESOURCES) {
      total += getResourceCountAtLeastQuality(planet.stockpile, r, q);
    }
    if (total >= recipe.baseRequired) {
      readyQuality = q;
      break;
    }
  }

  let availableAtMax = 0;
  let distinctTypesAtMax = 0;
  for (const r of RAW_RESOURCES) {
    const cnt = getResourceCountAtLeastQuality(planet.stockpile, r, maxQ);
    if (cnt > 0) {
      availableAtMax += cnt;
      distinctTypesAtMax += 1;
    }
  }

  return {
    readyQuality,
    availableAtMax,
    requiredAtMax: REFINING_ALLOY_RECIPES[maxQ].baseRequired,
    distinctTypesAtMax,
  };
}

export function getScienceRelicChance(
  state: GameState,
  planet: Planet,
  quality: ResourceQuality,
): number {
  const recipe = SCIENCE_RELIC_SYNTHESIS_RECIPES[quality];
  const tierBonus = Math.max(0, (planet.colonyTier - 1) * 0.04);
  const techBonus = hasTechLocal(state, 'col_refining') ? 0.05 : 0;
  return Math.min(0.98, Number((recipe.baseChance + tierBonus + techBonus).toFixed(2)));
}

export function getScienceReadiness(
  state: GameState,
  planet: Planet,
): {
  readyQuality: ResourceQuality | null;
  activeChance: number;
  baseTotal: number;
  alloyTotal: number;
} {
  let readyQuality: ResourceQuality | null = null;
  for (const q of ['high', 'normal', 'low'] as ResourceQuality[]) {
    const recipe = SCIENCE_RELIC_SYNTHESIS_RECIPES[q];
    const alloysAvail = getResourceCountAtLeastQuality(planet.stockpile, 'alloys', q);
    let baseAvail = 0;
    for (const r of RAW_RESOURCES) {
      baseAvail += getResourceCountAtLeastQuality(planet.stockpile, r, q);
    }
    if (alloysAvail >= recipe.alloyRequired && baseAvail >= recipe.baseRequired) {
      readyQuality = q;
      break;
    }
  }

  let baseTotal = 0;
  for (const r of RAW_RESOURCES) {
    baseTotal += getResourceCount(planet.stockpile, r);
  }
  const alloyTotal = getResourceCount(planet.stockpile, 'alloys');

  return {
    readyQuality,
    activeChance: readyQuality ? getScienceRelicChance(state, planet, readyQuality) : 0,
    baseTotal,
    alloyTotal,
  };
}

export interface ColonyOrbitNeedsStatus {
  label: string;
  isMissingInput: boolean;
}

export function getColonyOrbitNeedsStatus(
  state: GameState,
  planet: Planet,
): ColonyOrbitNeedsStatus | null {
  if (planet.owner !== 'player') return null;

  if (planet.focus === 'refining') {
    const readiness = getRefiningReadiness(planet);
    if (readiness.readyQuality) {
      return {
        label: `Refining ${QUALITY_META[readiness.readyQuality].short}`,
        isMissingInput: false,
      };
    }
    let rawTotal = 0;
    for (const r of RAW_RESOURCES) {
      rawTotal += getResourceCount(planet.stockpile, r);
    }
    const oreShort = Math.max(
      1,
      REFINING_ALLOY_RECIPES.low.baseRequired - rawTotal,
    );
    return {
      label: `Needs ${oreShort} Ore`,
      isMissingInput: true,
    };
  }

  if (planet.focus === 'science') {
    const readiness = getScienceReadiness(state, planet);
    if (!readiness.readyQuality) {
      const missingOre = Math.max(
        0,
        SCIENCE_RELIC_SYNTHESIS_RECIPES.low.baseRequired - readiness.baseTotal,
      );
      const missingAlloy = Math.max(
        0,
        SCIENCE_RELIC_SYNTHESIS_RECIPES.low.alloyRequired - readiness.alloyTotal,
      );
      if (missingOre > 0 && missingAlloy > 0) {
        return {
          label: `Needs ${missingOre} Ore & ${missingAlloy} Alloy`,
          isMissingInput: true,
        };
      }
      if (missingOre > 0) {
        return {
          label: `Needs ${missingOre} Ore`,
          isMissingInput: true,
        };
      }
      if (missingAlloy > 0) {
        return {
          label: `Needs ${missingAlloy} Alloy`,
          isMissingInput: true,
        };
      }
      return {
        label: 'Needs Ore & Alloy',
        isMissingInput: true,
      };
    }

    if (
      !state.activeResearchTechId &&
      getAvailableTechs(state).length > 0
    ) {
      return {
        label: 'Select Research',
        isMissingInput: true,
      };
    }
    return {
      label: `Synth ${Math.round(readiness.activeChance * 100)}%`,
      isMissingInput: false,
    };
  }

  return null;
}

export interface ColonyProductionItem {
  resourceId: ResourceId;
  quality?: ResourceQuality;
  detail?: string;
}

export interface ColonyProductionSummary {
  focus: ColonyFocus;
  active: boolean;
  items: ColonyProductionItem[];
  maxQuality?: ResourceQuality;
  statusLabel: string;
}

export function getColonyProductionSummary(
  state: GameState,
  planet: Planet,
): ColonyProductionSummary {
  if (planet.focus === 'harvesting') {
    const activeList = (planet.harvestResources ?? []).slice(0, getMaxHarvestSlots(planet));
    if (activeList.length === 0) {
      return {
        focus: 'harvesting',
        active: false,
        items: [],
        statusLabel: 'Idle — no harvest ore selected',
      };
    }
    const items: ColonyProductionItem[] = activeList.map((resId) => {
      const dep = planet.deposits[resId] ?? {
        ratePerSec: 0.15,
        purityRating: 0.35,
        baseQuality: 'low' as const,
        quality: 'low' as ResourceQuality,
      };
      const effectiveQ = getEffectiveHarvestQuality(planet, resId);
      const effRate = getEffectiveHarvestRatePerSec(state, planet, resId);
      return {
        resourceId: resId,
        quality: effectiveQ,
        detail: `${effRate.toFixed(2)}/s · ${Math.round(dep.purityRating * 100)}% purity`,
      };
    });
    return {
      focus: 'harvesting',
      active: true,
      items,
      statusLabel: 'Harvesting',
    };
  }

  if (planet.focus === 'refining') {
    const readiness = getRefiningReadiness(planet);
    const maxQ = getRefiningMaxQuality(planet);
    if (readiness.readyQuality) {
      return {
        focus: 'refining',
        active: true,
        items: [
          {
            resourceId: 'alloys',
            quality: readiness.readyQuality,
            detail: `Lv${planet.colonyTier} Smelter`,
          },
        ],
        maxQuality: maxQ,
        statusLabel: 'Refining',
      };
    }
    const needLabel = getColonyOrbitNeedsStatus(state, planet)?.label ?? 'Needs Ore';
    return {
      focus: 'refining',
      active: false,
      items: [
        {
          resourceId: 'alloys',
          quality: maxQ,
          detail: needLabel,
        },
      ],
      maxQuality: maxQ,
      statusLabel: `Idle — ${needLabel.toLowerCase()}`,
    };
  }

  if (planet.focus === 'science') {
    const readiness = getScienceReadiness(state, planet);
    if (readiness.readyQuality) {
      return {
        focus: 'science',
        active: true,
        items: [
          {
            resourceId: 'relics',
            quality: readiness.readyQuality,
            detail: `${Math.round(readiness.activeChance * 100)}% synthesis`,
          },
        ],
        statusLabel: 'Synthesizing',
      };
    }
    const needLabel =
      getColonyOrbitNeedsStatus(state, planet)?.label ?? 'Needs Ore & Alloy';
    return {
      focus: 'science',
      active: false,
      items: [
        {
          resourceId: 'relics',
          detail: needLabel,
        },
      ],
      statusLabel: `Idle — ${needLabel.toLowerCase()}`,
    };
  }

  const maxMfgQ = getManufacturingMaxQuality(planet);
  return {
    focus: 'manufacturing',
    active: true,
    items: [],
    maxQuality: maxMfgQ,
    statusLabel: `Crafts up to ${QUALITY_META[maxMfgQ].label} crates`,
  };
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
    text: '',
    suppressToast: true,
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
        const surveyCredits = 25 + planet.ring * 15;
        player.credits += surveyCredits;
        player.stats.creditsEarned += surveyCredits;
        const stats = computeShipStats(player, state.unlockedTechs);

        // Sonar ring at planet + floating loot popup at ship (no top toast)
        emit({
          kind: 'colony',
          text: '',
          suppressToast: true,
          sfx: 'probe',
          worldX: planet.x,
          worldY: planet.y,
        });
        emit({
          kind: 'loot',
          text: '',
          suppressToast: true,
          lootPopup: { kind: 'credits', amount: surveyCredits },
          worldX: player.x,
          worldY: player.y,
        });

        if (wideProbes && getPlayerCargoUsed(player) < stats.cargoCapacity) {
          addCargo(player.cargo, 'relics', 1);
          emit({
            kind: 'loot',
            text: '',
            suppressToast: true,
            lootPopup: { kind: 'resource', resourceId: 'relics', amount: 1 },
            worldX: player.x,
            worldY: player.y,
          });
        }

        if (planet.hasRuins && !planet.ruinsClaimed) {
          planet.ruinsClaimed = true;
          const bonusCredits = 65 + planet.ring * 40;
          player.credits += bonusCredits;
          player.stats.creditsEarned += bonusCredits;
          emit({
            kind: 'loot',
            text: '',
            suppressToast: true,
            lootPopup: { kind: 'credits', amount: bonusCredits },
            sfx: 'loot',
            worldX: player.x,
            worldY: player.y,
          });
          if (getPlayerCargoUsed(player) < stats.cargoCapacity) {
            const part = generateShipPart(rng, nextId('part'), planet.ring, 0.25);
            player.inventory.push(part);
            emit({
              kind: 'loot',
              text: '',
              suppressToast: true,
              lootPopup: {
                kind: 'part',
                partName: part.name,
                rarity: part.rarity,
              },
              sfx: 'loot',
              worldX: player.x,
              worldY: player.y,
            });
          }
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
  planet.harvestResources =
    focus === 'harvesting' && harvestResource ? [harvestResource] : [];
  planet.harvestAccumulators = {};
  planet.colonyTier = 1;
  planet.defenseLevel = 0;
  planet.mineReplenishTimer = 0;
  planet.defenseShipRespawnTimer = 0;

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
  if (planet.owner !== 'neutral' && planet.defenseHp > 0) return false;

  const cost = getColonizeCost(planet);
  if (player.credits < cost.credits) return false;
  if (getResourceCount(player.cargo, 'alloys') < cost.alloys) return false;

  player.credits -= cost.credits;
  removeCargo(player.cargo, 'alloys', cost.alloys);
  finalizeColonize(state, player, planet, focus, harvestResource, emit);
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

  const switchCost = getFocusSwitchCost(planet);
  if (player.credits < switchCost) {
    emit({
      kind: 'alert',
      text: `Need ${switchCost} CR to respecialize ${planet.name}.`,
      worldX: planet.x,
      worldY: planet.y,
    });
    return false;
  }

  const prevFocus = planet.focus;
  player.credits -= switchCost;
  planet.focus = focus;
  planet.colonyTier = 1;
  planet.harvestAccumulators = {};
  for (const r of RAW_RESOURCES) {
    const dep = planet.deposits[r];
    if (dep) {
      dep.quality = dep.baseQuality;
    }
  }
  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = Math.min(planet.defenseHp, planet.maxDefenseHp);

  if (focus === 'harvesting') {
    planet.harvestResources = [];
  }

  if (prevFocus === 'science' && state.activeResearchPlanetId === planet.id) {
    const otherSci = state.planets.find(
      (p) => p.id !== planet.id && p.owner === 'player' && p.focus === 'science',
    );
    state.activeResearchPlanetId = otherSci?.id ?? null;
  }

  emit({
    kind: 'colony',
    text: `${planet.name} respecialized to ${focus.toUpperCase()} (-${switchCost} CR, reset to Colony Lv 1).`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function toggleHarvestResource(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  resourceId: RawResourceId,
  _emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player' || player.faction !== 'player') return false;
  if (!RAW_RESOURCES.includes(resourceId)) return false;

  const maxSlots = getMaxHarvestSlots(planet);
  const current = Array.isArray(planet.harvestResources)
    ? [...planet.harvestResources]
    : [];

  const idx = current.indexOf(resourceId);
  if (idx >= 0) {
    current.splice(idx, 1);
    planet.harvestResources = current;
    return true;
  }

  if (maxSlots <= 1) {
    planet.harvestResources = [resourceId];
  } else if (current.length < maxSlots) {
    planet.harvestResources = [...current, resourceId];
  } else {
    // Replace oldest slot so switching at cap is single-tap friendly
    planet.harvestResources = [...current.slice(1), resourceId];
  }

  return true;
}

export function upgradeColony(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  rng: SeededRng,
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

  // Roll purity % chance to upgrade base resource deposit quality (up to High)
  const upgradedLabels: string[] = [];
  if (planet.focus === 'harvesting') {
    for (const r of RAW_RESOURCES) {
      const dep = planet.deposits[r];
      if (!dep || dep.quality === 'high') continue;
      if (rng.next() < dep.purityRating) {
        dep.quality = upgradeQualityStep(dep.quality);
        upgradedLabels.push(`${RESOURCES[r].short} → ${QUALITY_META[dep.quality].short}`);
      }
    }
  }

  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  const upgradeSuffix =
    upgradedLabels.length > 0 ? ` · Quality up: ${upgradedLabels.join(', ')}` : '';
  emit({
    kind: 'colony',
    text: `${planet.name} upgraded to Lv ${planet.colonyTier}${upgradeSuffix}`,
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
    text: `${planet.name} defenses Lv ${planet.defenseLevel}/4`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function toggleColonyExtraction(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player') return false;

  if (player.extractingPlanetId === planet.id) {
    player.extractingPlanetId = null;
    player.extractAccumulator = 0;
    return true;
  }

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return false;

  const stockTotal = getCargoUsed(planet.stockpile);
  if (stockTotal <= 0) return false;

  const stats = computeShipStats(player, state.unlockedTechs);
  if (getPlayerCargoUsed(player) >= stats.cargoCapacity) {
    emit({
      kind: 'alert',
      text: `Cargo full (${getPlayerCargoUsed(player)}/${stats.cargoCapacity})`,
      worldX: player.x,
      worldY: player.y,
    });
    return false;
  }

  player.depositingPlanetId = null;
  player.depositAccumulator = 0;
  player.sellingStationId = null;
  player.sellAccumulator = 0;
  player.extractingPlanetId = planet.id;
  player.extractAccumulator = 0;
  emit({
    kind: 'info',
    text: '',
    sfx: 'extract',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function getDepositableCargoCount(player: PlayerShip): number {
  let total = 0;
  for (const res of [...RAW_RESOURCES, 'alloys'] as const) {
    total += getResourceCount(player.cargo, res);
  }
  total += player.cargo.relics ?? 0;
  return total;
}

export interface PrioritizedCargoEntry extends CargoEntry {
  isPrimary: boolean; // true when item is a produced output (on extract) or colony need (on deposit)
}

export interface ColonyVisualNeedsInfo {
  mode: 'need' | 'produce' | 'idle';
  icons: ResourceId[];
  shortText: string;
}

export function isResourceProducedByColony(planet: Planet, resId: ResourceId): boolean {
  if (planet.owner !== 'player') return false;
  if (planet.focus === 'harvesting') {
    const active = (planet.harvestResources ?? []).slice(0, getMaxHarvestSlots(planet));
    return (RAW_RESOURCES as readonly string[]).includes(resId) && active.includes(resId as RawResourceId);
  }
  if (planet.focus === 'refining') return resId === 'alloys';
  if (planet.focus === 'science') return resId === 'relics';
  return false;
}

export function isResourceNeededByColony(
  state: GameState,
  planet: Planet,
  resId: ResourceId,
  quality?: ResourceQuality,
): boolean {
  if (planet.owner !== 'player' || resId === 'contraband') return false;
  if (planet.focus === 'refining') {
    return (RAW_RESOURCES as readonly string[]).includes(resId);
  }
  if (planet.focus === 'science') {
    if (resId === 'relics') return Boolean(state.activeResearchTechId);
    return resId === 'alloys' || (RAW_RESOURCES as readonly string[]).includes(resId);
  }
  if (planet.focus === 'manufacturing') {
    if (resId === 'relics') return planet.colonyTier >= 3;
    if (resId === 'alloys' || (RAW_RESOURCES as readonly string[]).includes(resId)) {
      const maxQ = getManufacturingMaxQuality(planet);
      return !quality || QUALITY_RANK[quality] >= QUALITY_RANK['low'] || QUALITY_RANK[maxQ] >= 0;
    }
  }
  return false;
}

export function getColonyVisualNeedsIcons(
  state: GameState,
  planet: Planet,
): ColonyVisualNeedsInfo {
  if (planet.focus === 'harvesting') {
    const active = (planet.harvestResources ?? []).slice(0, getMaxHarvestSlots(planet));
    if (active.length === 0) {
      return { mode: 'need', icons: [], shortText: 'Pick Ore' };
    }
    return { mode: 'produce', icons: active, shortText: '' };
  }

  if (planet.focus === 'refining') {
    const readiness = getRefiningReadiness(planet);
    if (readiness.readyQuality) {
      return { mode: 'produce', icons: ['alloys'], shortText: QUALITY_META[readiness.readyQuality].short };
    }
    let rawTotal = 0;
    for (const r of RAW_RESOURCES) rawTotal += getResourceCount(planet.stockpile, r);
    const short = Math.max(1, REFINING_ALLOY_RECIPES.low.baseRequired - rawTotal);
    return { mode: 'need', icons: ['silica'], shortText: `${short} Ore` };
  }

  if (planet.focus === 'science') {
    const readiness = getScienceReadiness(state, planet);
    if (!readiness.readyQuality) {
      const missingOre = Math.max(0, SCIENCE_RELIC_SYNTHESIS_RECIPES.low.baseRequired - readiness.baseTotal);
      const missingAlloy = Math.max(0, SCIENCE_RELIC_SYNTHESIS_RECIPES.low.alloyRequired - readiness.alloyTotal);
      const icons: ResourceId[] = [];
      if (missingOre > 0) icons.push('silica');
      if (missingAlloy > 0) icons.push('alloys');
      if (icons.length === 0) icons.push('silica', 'alloys');
      return {
        mode: 'need',
        icons,
        shortText:
          missingOre > 0 && missingAlloy > 0
            ? `${missingOre}+${missingAlloy}`
            : `${Math.max(1, missingOre || missingAlloy)}`,
      };
    }
    if (!state.activeResearchTechId && getAvailableTechs(state).length > 0) {
      return { mode: 'need', icons: ['relics'], shortText: 'Pick Tech' };
    }
    return {
      mode: 'produce',
      icons: ['relics'],
      shortText: `${Math.round(readiness.activeChance * 100)}%`,
    };
  }

  const maxMfgQ = getManufacturingMaxQuality(planet);
  return {
    mode: 'idle',
    icons: ['alloys'],
    shortText: `Crate ${QUALITY_META[maxMfgQ].short}`,
  };
}

export function getColonyExtractOrderedEntries(planet: Planet): PrioritizedCargoEntry[] {
  const entries = listCargoEntries(planet.stockpile);
  if (entries.length === 0) return [];

  const activeHarvests = new Set(
    (planet.harvestResources ?? []).slice(0, getMaxHarvestSlots(planet)),
  );

  const scoreEntry = (e: CargoEntry): number => {
    const qBonus = e.quality ? QUALITY_RANK[e.quality] * 2 : 0;
    if (planet.focus === 'harvesting') {
      if ((RAW_RESOURCES as readonly string[]).includes(e.id) && activeHarvests.has(e.id as RawResourceId)) {
        return 100 + qBonus;
      }
      if ((RAW_RESOURCES as readonly string[]).includes(e.id)) return 70 + qBonus;
      if (e.id === 'alloys') return 55 + qBonus;
      if (e.id === 'relics') return 45;
      return 35;
    }
    if (planet.focus === 'refining') {
      if (e.id === 'alloys') return 100 + qBonus;
      if (e.id === 'relics') return 65;
      if (e.id === 'contraband') return 55;
      // Extract raw inputs last so smelter keeps running unless drained
      return 20 + qBonus;
    }
    if (planet.focus === 'science') {
      if (e.id === 'relics') return 100;
      if (e.id === 'contraband') return 65;
      // Extract synthesis inputs last
      return 20 + qBonus;
    }
    // Manufacturing
    if (e.id === 'contraband') return 75;
    if (e.id === 'relics') return 55;
    if (e.id === 'alloys') return 45 + qBonus;
    return 35 + qBonus;
  };

  return entries
    .map((e) => ({
      ...e,
      isPrimary: isResourceProducedByColony(planet, e.id),
      _score: scoreEntry(e),
    }))
    .sort((a, b) => b._score - a._score)
    .map(({ _score: _, ...rest }) => rest);
}

export function getColonyDepositOrderedEntries(
  state: GameState,
  planet: Planet,
  cargo: CargoManifest,
): PrioritizedCargoEntry[] {
  const entries = listCargoEntries(cargo).filter((e) => e.id !== 'contraband');
  if (entries.length === 0) return [];

  const activeHarvests = new Set(
    (planet.harvestResources ?? []).slice(0, getMaxHarvestSlots(planet)),
  );
  const readinessSci = planet.focus === 'science' ? getScienceReadiness(state, planet) : null;
  const maxRefQ = planet.focus === 'refining' ? getRefiningMaxQuality(planet) : 'high';
  const maxMfgQ = planet.focus === 'manufacturing' ? getManufacturingMaxQuality(planet) : 'high';

  const scoreEntry = (e: CargoEntry): number => {
    const qRank = e.quality ? QUALITY_RANK[e.quality] : 1;

    if (planet.focus === 'refining') {
      if ((RAW_RESOURCES as readonly string[]).includes(e.id)) {
        // Prefer ores missing from stockpile to trigger +1 mixed-ore synergy bonus, and grades matching smelter tier
        const inVault = getResourceCount(planet.stockpile, e.id);
        const synergyBoost = inVault === 0 ? 12 : 0;
        const fitsCapBoost = e.quality && QUALITY_RANK[e.quality] <= QUALITY_RANK[maxRefQ] ? 6 : 0;
        return 100 + synergyBoost + fitsCapBoost + qRank * 2;
      }
      if (e.id === 'alloys') return 25 + qRank;
      return 15;
    }

    if (planet.focus === 'science') {
      if (e.id === 'relics' && state.activeResearchTechId) {
        return 130;
      }
      const needAlloyMore =
        readinessSci &&
        readinessSci.alloyTotal < SCIENCE_RELIC_SYNTHESIS_RECIPES.low.alloyRequired &&
        readinessSci.baseTotal >= SCIENCE_RELIC_SYNTHESIS_RECIPES.low.baseRequired;
      if (e.id === 'alloys') {
        return (needAlloyMore ? 118 : 104) + qRank * 2;
      }
      if ((RAW_RESOURCES as readonly string[]).includes(e.id)) {
        return (needAlloyMore ? 102 : 112) + qRank * 2;
      }
      return 40;
    }

    if (planet.focus === 'manufacturing') {
      const meetsMax = e.quality ? QUALITY_RANK[e.quality] >= QUALITY_RANK[maxMfgQ] : false;
      if (e.id === 'alloys') return (meetsMax ? 115 : 92) + qRank * 2;
      if ((RAW_RESOURCES as readonly string[]).includes(e.id)) {
        return (meetsMax ? 108 : 88) + qRank * 2;
      }
      if (e.id === 'relics') return planet.colonyTier >= 3 ? 105 : 45;
      return 20;
    }

    // Harvesting colony: non-produced items first, produced raw ores last
    if ((RAW_RESOURCES as readonly string[]).includes(e.id) && activeHarvests.has(e.id as RawResourceId)) {
      return 20 + qRank;
    }
    return 50 + qRank;
  };

  return entries
    .map((e) => ({
      ...e,
      isPrimary: isResourceNeededByColony(state, planet, e.id, e.quality),
      _score: scoreEntry(e),
    }))
    .sort((a, b) => b._score - a._score)
    .map(({ _score: _, ...rest }) => rest);
}

function transferSingleUnitToColony(
  state: GameState,
  planet: Planet,
  player: PlayerShip,
): ResourceId | null {
  const ordered = getColonyDepositOrderedEntries(state, planet, player.cargo);
  const first = ordered[0];
  if (!first || first.amount <= 0) return null;
  removeCargo(player.cargo, first.id, 1, first.quality);
  addCargo(planet.stockpile, first.id, 1, first.quality ?? 'normal');
  return first.id;
}

export function toggleColonyDeposit(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== 'player') return false;

  if (player.depositingPlanetId === planet.id) {
    player.depositingPlanetId = null;
    player.depositAccumulator = 0;
    return true;
  }

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return false;

  if (getDepositableCargoCount(player) <= 0) return false;

  const cap = getColonyStorageCap(state, planet);
  if (getCargoUsed(planet.stockpile) >= cap) {
    emit({
      kind: 'alert',
      text: `${planet.name} vault full (${getCargoUsed(planet.stockpile)}/${cap})`,
      worldX: planet.x,
      worldY: planet.y,
    });
    return false;
  }

  player.extractingPlanetId = null;
  player.extractAccumulator = 0;
  player.sellingStationId = null;
  player.sellAccumulator = 0;
  player.depositingPlanetId = planet.id;
  player.depositAccumulator = 0;

  emit({
    kind: 'info',
    text: '',
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function tickColonyDeposit(
  state: GameState,
  dt: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const player of Object.values(state.players)) {
    if (!player.alive || !player.depositingPlanetId) continue;

    const planet = state.planets.find((p) => p.id === player.depositingPlanetId);
    if (!planet || planet.owner !== 'player') {
      player.depositingPlanetId = null;
      player.depositAccumulator = 0;
      continue;
    }

    const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
    if (dist > planet.orbitRadius + 65) {
      player.depositingPlanetId = null;
      player.depositAccumulator = 0;
      continue;
    }

    const cap = getColonyStorageCap(state, planet);
    if (
      getDepositableCargoCount(player) <= 0 ||
      getCargoUsed(planet.stockpile) >= cap
    ) {
      player.depositingPlanetId = null;
      player.depositAccumulator = 0;
      continue;
    }

    const stats = computeShipStats(player, state.unlockedTechs);
    const unitsPerSec = Math.max(1.8, stats.miningRate * 1.4);
    player.depositAccumulator += dt * unitsPerSec;

    let movedAny = false;
    while (player.depositAccumulator >= 1) {
      if (
        getDepositableCargoCount(player) <= 0 ||
        getCargoUsed(planet.stockpile) >= cap
      ) {
        player.depositingPlanetId = null;
        player.depositAccumulator = 0;
        break;
      }
      const movedId = transferSingleUnitToColony(state, planet, player);
      if (!movedId) {
        player.depositingPlanetId = null;
        player.depositAccumulator = 0;
        break;
      }
      player.depositAccumulator -= 1;
      movedAny = true;
      if (movedId === 'relics' && planet.focus === 'science') {
        advanceScienceColonyResearch(state, planet, emit);
      }
    }

    if (
      movedAny &&
      (getDepositableCargoCount(player) <= 0 ||
        getCargoUsed(planet.stockpile) >= cap)
    ) {
      player.depositingPlanetId = null;
      player.depositAccumulator = 0;
      emit({
        kind: 'info',
        text: '',
        sfx: 'trade',
        worldX: planet.x,
        worldY: planet.y,
      });
    }
  }
}

function transferSingleUnitFromColony(
  planet: Planet,
  player: PlayerShip,
): { resourceId: ResourceId; quality?: ResourceQuality } | null {
  const ordered = getColonyExtractOrderedEntries(planet);
  const first = ordered[0];
  if (!first || first.amount <= 0) return null;
  removeCargo(planet.stockpile, first.id, 1, first.quality);
  addCargo(player.cargo, first.id, 1, first.quality ?? 'normal');
  return { resourceId: first.id, quality: first.quality };
}

export function tickColonyExtraction(
  state: GameState,
  dt: number,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const player of Object.values(state.players)) {
    if (!player.alive || !player.extractingPlanetId) continue;

    const planet = state.planets.find((p) => p.id === player.extractingPlanetId);
    if (!planet || planet.owner !== 'player') {
      player.extractingPlanetId = null;
      player.extractAccumulator = 0;
      continue;
    }

    const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
    if (dist > planet.orbitRadius + 65) {
      player.extractingPlanetId = null;
      player.extractAccumulator = 0;
      continue;
    }

    const stats = computeShipStats(player, state.unlockedTechs);
    if (
      getCargoUsed(planet.stockpile) <= 0 ||
      getPlayerCargoUsed(player) >= stats.cargoCapacity
    ) {
      player.extractingPlanetId = null;
      player.extractAccumulator = 0;
      continue;
    }

    const unitsPerSec = Math.max(1.8, stats.miningRate * 1.4);
    player.extractAccumulator += dt * unitsPerSec;

    let movedThisTick = 0;
    const extractedBatches = new Map<
      string,
      { resourceId: ResourceId; quality?: ResourceQuality; amount: number }
    >();

    while (player.extractAccumulator >= 1) {
      if (
        getCargoUsed(planet.stockpile) <= 0 ||
        getPlayerCargoUsed(player) >= stats.cargoCapacity
      ) {
        player.extractingPlanetId = null;
        player.extractAccumulator = 0;
        break;
      }
      const moved = transferSingleUnitFromColony(planet, player);
      if (!moved) {
        player.extractingPlanetId = null;
        player.extractAccumulator = 0;
        break;
      }
      player.extractAccumulator -= 1;
      movedThisTick += 1;
      const key = `${moved.resourceId}:${moved.quality ?? ''}`;
      const prev = extractedBatches.get(key);
      if (prev) {
        prev.amount += 1;
      } else {
        extractedBatches.set(key, {
          resourceId: moved.resourceId,
          quality: moved.quality,
          amount: 1,
        });
      }
    }

    if (movedThisTick > 0) {
      for (const batch of extractedBatches.values()) {
        emit({
          kind: 'loot',
          text: '',
          suppressToast: true,
          lootPopup: {
            kind: 'resource',
            resourceId: batch.resourceId,
            amount: batch.amount,
            quality: batch.quality,
          },
          worldX: player.x,
          worldY: player.y,
        });
      }
      if ((planet.defenseLevel ?? 0) === 0) {
        player.mercenaryHeat = Math.min(
          0.75,
          player.mercenaryHeat + movedThisTick * 0.02,
        );
      }
      if (
        getCargoUsed(planet.stockpile) <= 0 ||
        getPlayerCargoUsed(player) >= stats.cargoCapacity
      ) {
        player.extractingPlanetId = null;
        player.extractAccumulator = 0;
        emit({
          kind: 'info',
          text: '',
          sfx: 'extract',
          worldX: planet.x,
          worldY: planet.y,
        });
      }
    }
  }
}

export function extractColonyCargo(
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

  const stats = computeShipStats(player, state.unlockedTechs);
  const freeSpace = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(player));
  if (freeSpace <= 0) {
    emit({
      kind: 'alert',
      text: `Cargo full (${getPlayerCargoUsed(player)}/${stats.cargoCapacity})`,
      worldX: player.x,
      worldY: player.y,
    });
    return 0;
  }

  const resolvedQ = isRatedResource(resourceId) ? (quality ?? 'normal') : undefined;
  const avail = getResourceCount(planet.stockpile, resourceId, resolvedQ);
  const qty = Math.min(avail, freeSpace, Math.floor(amount));
  if (qty <= 0) return 0;

  removeCargo(planet.stockpile, resourceId, qty, resolvedQ);
  addCargo(player.cargo, resourceId, qty, resolvedQ ?? 'normal');

  if ((planet.defenseLevel ?? 0) === 0) {
    player.mercenaryHeat = Math.min(0.75, player.mercenaryHeat + qty * 0.02);
  }

  emit({
    kind: 'loot',
    text: '',
    suppressToast: true,
    sfx: 'extract',
    lootPopup: {
      kind: 'resource',
      resourceId,
      amount: qty,
      quality: resolvedQ,
    },
    worldX: player.x,
    worldY: player.y,
  });
  return qty;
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

  emit({
    kind: 'info',
    text: '',
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });

  if (resourceId === 'relics' && planet.focus === 'science') {
    advanceScienceColonyResearch(state, planet, emit);
  }
  return qty;
}

export function craftEquipmentBox(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  slot: PartSlotType,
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

  const maxQ = getManufacturingMaxQuality(planet);
  if (QUALITY_RANK[quality] > QUALITY_RANK[maxQ]) {
    return null;
  }

  const stats = computeShipStats(player, state.unlockedTechs);
  if (getPlayerCargoUsed(player) >= stats.cargoCapacity) {
    emit({
      kind: 'alert',
      text: `Cargo full (${getPlayerCargoUsed(player)}/${stats.cargoCapacity})`,
      worldX: planet.x,
      worldY: planet.y,
    });
    return null;
  }

  // Quantum Relics can ONLY be applied when manufacturing High-Grade gear
  const boxSpec = MANUFACTURING_BOX_SPECS[quality];
  const effectiveUseRelic = Boolean(boxSpec.allowRelics && quality === 'high' && useQuantumRelic);
  const costs = getCrateIngredientCosts(slot, quality);
  const relicCost = effectiveUseRelic ? costs.relicCost : 0;

  // Higher-quality base resources & alloys can fill lower-quality crates (>= quality)
  for (const ing of costs.baseCosts) {
    if (getCombinedResourceTotalAtLeastQuality(planet, player, ing.id, quality) < ing.amount) {
      return null;
    }
  }
  if (getCombinedResourceTotalAtLeastQuality(planet, player, 'alloys', quality) < costs.alloyCost) {
    return null;
  }
  if (relicCost > 0 && getCombinedResourceTotal(planet, player, 'relics') < relicCost) {
    return null;
  }

  for (const ing of costs.baseCosts) {
    consumeCombinedResource(planet, player, ing.id, ing.amount, undefined, quality);
  }
  consumeCombinedResource(planet, player, 'alloys', costs.alloyCost, undefined, quality);
  if (relicCost > 0) {
    consumeCombinedResource(planet, player, 'relics', relicCost);
  }

  const hasPrecision = hasTechLocal(state, 'col_manufacturing');
  const part = generateLootBoxPart(
    rng,
    nextId('part'),
    planet.colonyTier,
    slot,
    quality,
    effectiveUseRelic,
    hasPrecision,
  );
  player.inventory.push(part);

  emit({
    kind: 'loot',
    text: '',
    suppressToast: true,
    lootPopup: {
      kind: 'part',
      partName: part.name,
      rarity: part.rarity,
    },
    sfx: 'loot',
    worldX: player.x,
    worldY: player.y,
  });

  return part;
}

export function tickColonies(
  state: GameState,
  dt: number,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const refiningTechMult = hasTechLocal(state, 'col_refining') ? 1.35 : 1.0;
  const hasDefenseTech = hasTechLocal(state, 'col_defense');

  for (const planet of state.planets) {
    if (planet.owner !== 'player') continue;

    // 1. Decay supplyBonus gently over time (refreshed by active logistics routes)
    if (planet.supplyBonus > 0) {
      planet.supplyBonus = Math.max(0, planet.supplyBonus - dt * 0.012);
    }

    // 2. Replenish missing friendly proximity mines on Lv 3+ colonies
    const defSpec = PLANET_DEFENSE_LEVELS[planet.defenseLevel ?? 0];
    if (defSpec?.deploysFriendlyMines) {
      const liveMines = (state.mines ?? []).filter(
        (m) => m.planetId === planet.id && m.owner === 'player',
      ).length;
      if (liveMines < 4) {
        planet.mineReplenishTimer = (planet.mineReplenishTimer ?? 0) + dt;
        if (planet.mineReplenishTimer >= 45) {
          planet.mineReplenishTimer = 0;
          spawnPlanetMines(state, planet, 'player', 1, rng, nextId);
        }
      } else {
        planet.mineReplenishTimer = 0;
      }
    }

    // 3. Maintain / respawn Planetary Defense Spaceships (Lv 3 = 1 ship, Lv 4 = 2 ships)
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
        }
      } else {
        planet.defenseShipRespawnTimer = 0;
      }
    }

    // 4. Colony production
    const storageCap = getColonyStorageCap(state, planet);
    const currentUsed = getCargoUsed(planet.stockpile);

    if (planet.focus === 'harvesting') {
      if (currentUsed >= storageCap) continue;
      const maxSlots = getMaxHarvestSlots(planet);
      const activeList = (planet.harvestResources ?? []).slice(0, maxSlots);
      if (activeList.length === 0) continue;
      if (!planet.harvestAccumulators) planet.harvestAccumulators = {};

      for (const chosenRes of activeList) {
        const freeSpace = Math.max(0, storageCap - getCargoUsed(planet.stockpile));
        if (freeSpace <= 0) break;
        const ratePerSec = getEffectiveHarvestRatePerSec(state, planet, chosenRes);
        const nextAccum = (planet.harvestAccumulators[chosenRes] ?? 0) + ratePerSec * dt;
        if (nextAccum >= 1) {
          const whole = Math.min(freeSpace, Math.floor(nextAccum));
          planet.harvestAccumulators[chosenRes] = nextAccum - whole;
          const harvestQuality = getEffectiveHarvestQuality(planet, chosenRes);
          addCargo(planet.stockpile, chosenRes, whole, harvestQuality);
        } else {
          planet.harvestAccumulators[chosenRes] = nextAccum;
        }
      }
      continue;
    }

    planet.productionTimer += dt;
    if (planet.productionTimer < 4.0) continue;
    planet.productionTimer -= 4.0;

    if (planet.focus === 'refining') {
      // Strictly requires quality base resources before generating Refined Alloys (no free fallback!).
      // Supports any combination of different base resources; 2+ distinct types award +1 Synergy Bonus.
      const maxQ = getRefiningMaxQuality(planet);
      const maxRank = QUALITY_RANK[maxQ];

      let chosenOutputQ: ResourceQuality | null = null;
      for (const q of [...QUALITY_ORDER].reverse()) {
        if (QUALITY_RANK[q] > maxRank) continue;
        const recipe = REFINING_ALLOY_RECIPES[q];
        let availTotal = 0;
        for (const r of RAW_RESOURCES) {
          availTotal += getResourceCountAtLeastQuality(planet.stockpile, r, q);
        }
        if (availTotal >= recipe.baseRequired) {
          chosenOutputQ = q;
          break;
        }
      }

      if (chosenOutputQ) {
        const recipe = REFINING_ALLOY_RECIPES[chosenOutputQ];
        let remaining = recipe.baseRequired;
        const usedTypes = new Set<RawResourceId>();

        // Round-robin across base resources first so mixed resource stockpiles trigger Synergy Bonus!
        let safety = 0;
        while (remaining > 0 && safety < 12) {
          safety++;
          let progressed = false;
          for (const r of RAW_RESOURCES) {
            if (remaining <= 0) break;
            if (getResourceCountAtLeastQuality(planet.stockpile, r, chosenOutputQ) > 0) {
              const taken = removeCargo(planet.stockpile, r, 1, undefined, chosenOutputQ);
              if (taken > 0) {
                remaining -= taken;
                usedTypes.add(r);
                progressed = true;
              }
            }
          }
          if (!progressed) break;
        }

        const hasSynergy = usedTypes.size >= 2;
        const baseOut = recipe.outputBase + (hasSynergy ? recipe.synergyBonus : 0);
        const techBonus = refiningTechMult > 1.2 && rng.next() < 0.35 ? 1 : 0;
        const supplyExtra = planet.supplyBonus >= 0.8 && rng.next() < 0.3 ? 1 : 0;
        const spaceNow = Math.max(0, storageCap - getCargoUsed(planet.stockpile));
        const totalOut = Math.min(spaceNow, baseOut + techBonus + supplyExtra);
        if (totalOut > 0) {
          addCargo(planet.stockpile, 'alloys', totalOut, chosenOutputQ);
        }
      }
    } else if (planet.focus === 'science') {
      // Strictly requires base resources + Refined Alloys in planetary storage.
      // Higher-quality inputs yield a significantly higher probability of generating a Quantum Relic.
      let chosenQ: ResourceQuality | null = null;
      for (const q of [...QUALITY_ORDER].reverse()) {
        const recipe = SCIENCE_RELIC_SYNTHESIS_RECIPES[q];
        const alloysAvail = getResourceCountAtLeastQuality(planet.stockpile, 'alloys', q);
        let baseAvail = 0;
        for (const r of RAW_RESOURCES) {
          baseAvail += getResourceCountAtLeastQuality(planet.stockpile, r, q);
        }
        if (alloysAvail >= recipe.alloyRequired && baseAvail >= recipe.baseRequired) {
          chosenQ = q;
          break;
        }
      }

      if (chosenQ) {
        const recipe = SCIENCE_RELIC_SYNTHESIS_RECIPES[chosenQ];
        // Consume base resources (round-robin, lowest qualifying quality first)
        let remBase = recipe.baseRequired;
        let safety = 0;
        while (remBase > 0 && safety < 12) {
          safety++;
          let progressed = false;
          for (const r of RAW_RESOURCES) {
            if (remBase <= 0) break;
            if (getResourceCountAtLeastQuality(planet.stockpile, r, chosenQ) > 0) {
              const taken = removeCargo(planet.stockpile, r, 1, undefined, chosenQ);
              if (taken > 0) {
                remBase -= taken;
                progressed = true;
              }
            }
          }
          if (!progressed) break;
        }
        // Consume Refined Alloys (>= chosenQ)
        removeCargo(planet.stockpile, 'alloys', recipe.alloyRequired, undefined, chosenQ);

        // Roll for Quantum Relic synthesis (higher input quality => higher likelihood)
        const relicChance = getScienceRelicChance(state, planet, chosenQ);
        if (rng.next() < relicChance) {
          const freeSpace = Math.max(0, storageCap - getCargoUsed(planet.stockpile));
          if (freeSpace > 0) {
            addCargo(planet.stockpile, 'relics', 1);
          }
        }
      }

      // Automatically feed stored/synthesized Quantum Relics into the selected tech research
      advanceScienceColonyResearch(state, planet, emit);
    }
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
