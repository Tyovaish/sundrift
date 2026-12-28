import {
  FACTIONS,
  PLANET_DEFENSE_LEVELS,
  PROBE_COST,
  RAW_RESOURCES,
  RESOURCE_LIST,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  ColonyFocus,
  FactionId,
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  Rarity,
  ShipPart,
} from '../core/types';
import { spawnPlanetMines } from './enemyFactory';
import { revealFogAt } from './galaxyGen';
import { computeShipStats, generateShipPart, getCargoUsed } from './lootGen';
import { onPlanetCapturedForQuest } from './quests';

const RARITY_RANK: Record<Rarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  relic: 3,
};

function partScore(part: ShipPart): number {
  return RARITY_RANK[part.rarity] * 10000 + part.tier * 1000 + part.value;
}

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

function computePlanetMaxDefenseHp(state: GameState, planet: Planet): number {
  const defMult = hasTechLocal(state, 'col_defense') ? 1.6 : 1.0;
  const bonusHp = PLANET_DEFENSE_LEVELS[planet.defenseLevel ?? 0]?.bonusHp ?? 0;
  return Math.round(
    (100 + planet.ring * 45 + (planet.colonyTier - 1) * 70 + bonusHp) * defMult,
  );
}

function findPlayerByFaction(
  state: GameState,
  faction: FactionId,
): PlayerShip | undefined {
  const local = state.players[state.localPlayerId];
  if (local && local.faction === faction) return local;
  return Object.values(state.players).find((p) => p.faction === faction);
}

export function getProbeCost(faction: FactionId): number {
  return Math.max(10, Math.round(PROBE_COST * FACTIONS[faction].probeCostMult));
}

export function getColonizeCost(
  planet: Planet,
  faction: FactionId,
): { credits: number; alloys: number } {
  const mult = FACTIONS[faction].colonizeCostMult;
  const baseCredits = 120 + (planet.ring - 1) * 90;
  const baseAlloys = planet.ring >= 2 ? (planet.ring - 1) * 3 : 0;
  return {
    credits: Math.round(baseCredits * mult),
    alloys: Math.max(0, Math.round(baseAlloys * mult)),
  };
}

export function getUpgradeColonyCost(planet: Planet): {
  credits: number;
  alloys: number;
} {
  if (planet.colonyTier <= 1) {
    return { credits: 260, alloys: 5 };
  }
  return { credits: 520, alloys: 10 };
}

export function getPlanetDefenseUpgradeCost(planet: Planet): {
  credits: number;
  alloys: number;
  nextLevel: number;
  label: string;
} {
  const nextLevel = Math.min(3, (planet.defenseLevel ?? 0) + 1);
  const spec = PLANET_DEFENSE_LEVELS[nextLevel] ?? PLANET_DEFENSE_LEVELS[3];
  const alloys = nextLevel === 1 && planet.ring === 1 ? 0 : spec.alloys;
  return {
    credits: spec.credits,
    alloys,
    nextLevel,
    label: spec.label,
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

  const cost = getProbeCost(player.faction);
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

      const player = state.players[probe.playerId] ?? state.players[state.localPlayerId];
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

        if (planet.hasRuins && !planet.ruinsClaimed) {
          planet.ruinsClaimed = true;
          const bonusCredits = 65 + planet.ring * 40;
          player.credits += bonusCredits;
          player.stats.creditsEarned += bonusCredits;
          const part = generateShipPart(
            rng,
            nextId('part'),
            planet.ring,
            0.25 + FACTIONS[player.faction].lootRarityBonus,
          );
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
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  planet.owner = player.faction;
  planet.focus = focus;
  planet.colonyTier = 1;
  planet.defenseLevel = 0;
  planet.mineReplenishTimer = 0;
  planet.assimilationProgress = 0;

  state.mines = (state.mines ?? []).filter(
    (m) => m.planetId !== planet.id || m.owner === player.faction,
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

  const detRng = new SeededRng((state.seed ^ state.tick ^ planet.ring * 997) >>> 0);
  const nextId = (p: string): string => `${p}_${state.nextEntitySeq++}`;
  onPlanetCapturedForQuest(state, planet, player, detRng, nextId, emit);
  checkVictory(state, emit);
}

export function colonizePlanet(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  focus: ColonyFocus,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !planet.probed || planet.owner === player.faction) return false;
  if (planet.owner !== 'neutral' && planet.defenseHp > 0) return false;

  const cost = getColonizeCost(planet, player.faction);
  if (player.credits < cost.credits) return false;
  if ((player.cargo.alloys ?? 0) < cost.alloys) return false;

  player.credits -= cost.credits;
  player.cargo.alloys = (player.cargo.alloys ?? 0) - cost.alloys;
  finalizeColonize(state, player, planet, focus, emit);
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
  if (!planet || planet.owner !== player.faction) return false;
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

export function upgradeColony(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== player.faction || planet.colonyTier >= 3) {
    return false;
  }

  const cost = getUpgradeColonyCost(planet);
  if (player.credits < cost.credits || (player.cargo.alloys ?? 0) < cost.alloys) {
    return false;
  }

  player.credits -= cost.credits;
  player.cargo.alloys = (player.cargo.alloys ?? 0) - cost.alloys;
  planet.colonyTier += 1;

  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  emit({
    kind: 'colony',
    text: `${planet.name} upgraded to Colony Tier ${planet.colonyTier}!`,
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
  if (!planet || planet.owner !== player.faction || (planet.defenseLevel ?? 0) >= 3) {
    return false;
  }

  const cost = getPlanetDefenseUpgradeCost(planet);
  if (player.credits < cost.credits || (player.cargo.alloys ?? 0) < cost.alloys) {
    return false;
  }

  player.credits -= cost.credits;
  player.cargo.alloys = (player.cargo.alloys ?? 0) - cost.alloys;
  planet.defenseLevel = (planet.defenseLevel ?? 0) + 1;

  planet.maxDefenseHp = computePlanetMaxDefenseHp(state, planet);
  planet.defenseHp = planet.maxDefenseHp;

  const spec = PLANET_DEFENSE_LEVELS[planet.defenseLevel];
  if (spec?.deploysFriendlyMines) {
    state.mines = (state.mines ?? []).filter(
      (m) => m.planetId !== planet.id || m.owner === player.faction,
    );
    const existingFriendly = state.mines.filter(
      (m) => m.planetId === planet.id && m.owner === player.faction,
    ).length;
    const needed = Math.max(0, 4 - existingFriendly);
    if (needed > 0) {
      spawnPlanetMines(state, planet, player.faction, needed, rng, nextId);
    }
  }

  emit({
    kind: 'colony',
    text: `${planet.name} orbital defenses upgraded: ${spec?.label ?? cost.label} (Lv ${planet.defenseLevel}/3)!`,
    sfx: 'trade',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function stripMinePlanet(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!FACTIONS[player.faction].canStripMine) return false;
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !planet.probed || planet.stripMined) return false;
  if (planet.owner !== player.faction) return false;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 45) return false;

  planet.stripMined = true;

  let bestRes: 'silica' | 'helium' | 'aether' | 'biospice' = 'silica';
  let bestVal = -1;
  for (const r of RAW_RESOURCES) {
    if (planet.richness[r] > bestVal) {
      bestVal = planet.richness[r];
      bestRes = r;
    }
    planet.richness[r] = 0.15;
  }

  const rawBurst = Math.round(10 + planet.ring * 4);
  const alloyBurst = Math.round(3 + planet.ring);
  const creditBurst = 85 + planet.ring * 35;

  planet.stockpile[bestRes] = (planet.stockpile[bestRes] ?? 0) + rawBurst;
  planet.stockpile.alloys = (planet.stockpile.alloys ?? 0) + alloyBurst;

  player.credits += creditBurst;
  player.stats.creditsEarned += creditBurst;
  player.mercenaryHeat = Math.min(1, player.mercenaryHeat + 0.35);

  emit({
    kind: 'colony',
    text: `Strip-mined ${planet.name}: +${rawBurst} ${bestRes.toUpperCase()}, +${alloyBurst} ALY stockpiled, +${creditBurst} CR.`,
    sfx: 'extract',
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function assimilatePlanet(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !planet.probed || planet.owner === player.faction) return false;

  if (planet.assimilationProgress >= 100) {
    finalizeColonize(state, player, planet, 'science', emit);
    return true;
  }

  const isSolstice = player.faction === 'solstice';
  const cost = isSolstice ? 75 : 125;
  if (player.credits < cost) return false;

  player.credits -= cost;
  const boost = isSolstice ? 60 : 40;
  planet.assimilationProgress = Math.min(100, planet.assimilationProgress + boost);

  if (planet.assimilationProgress >= 100) {
    finalizeColonize(state, player, planet, 'science', emit);
  } else {
    emit({
      kind: 'colony',
      text: `Diplomatic outreach at ${planet.name}: ${Math.round(planet.assimilationProgress)}% aligned.`,
      sfx: 'trade',
      worldX: planet.x,
      worldY: planet.y,
    });
  }
  return true;
}

export function collectColonyStockpile(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || planet.owner !== player.faction) return false;

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 55) return false;

  const stats = computeShipStats(player, state.unlockedTechs);
  let moved = 0;

  for (const res of RESOURCE_LIST) {
    const avail = planet.stockpile[res] ?? 0;
    if (avail <= 0) continue;
    const space = Math.max(0, stats.cargoCapacity - getCargoUsed(player.cargo));
    if (space <= 0) break;
    const take = Math.min(avail, space);
    planet.stockpile[res] = avail - take;
    player.cargo[res] = (player.cargo[res] ?? 0) + take;
    moved += take;
  }

  if (moved > 0) {
    emit({
      kind: 'info',
      text: `Loaded ${moved} resources from ${planet.name} stockpile.`,
      sfx: 'loot',
      worldX: planet.x,
      worldY: planet.y,
    });
    return true;
  }
  return false;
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
  const assimilationMult = hasTechLocal(state, 'col_refining') ? 1.65 : 1.0;
  const mfgFast = hasTechLocal(state, 'col_manufacturing');

  for (const planet of state.planets) {
    if (planet.owner === 'neutral' || planet.owner === 'bandit') continue;

    const ownerPlayer = findPlayerByFaction(state, planet.owner);
    if (!ownerPlayer) continue;

    const faction = FACTIONS[ownerPlayer.faction];
    const tierMult = 1 + (planet.colonyTier - 1) * 0.55;

    // Slow defense regen on friendly colonies
    if (planet.defenseHp < planet.maxDefenseHp) {
      planet.defenseHp = Math.min(planet.maxDefenseHp, planet.defenseHp + 2.5 * dt);
    }

    planet.productionTimer += dt;
    if (planet.productionTimer >= 4.0) {
      planet.productionTimer -= 4.0;
      const cap = 48 * planet.colonyTier;

      if (planet.focus === 'extraction') {
        // Collect multiple native raw resources weighted by planet richness
        const ranked = [...RAW_RESOURCES].sort(
          (a, b) => planet.richness[b] - planet.richness[a],
        );
        const primary = ranked[0];
        const secondary = ranked[1];
        const gain1 = Math.max(
          1,
          Math.round(planet.richness[primary] * 2.2 * tierMult * drillsMult * faction.extractYieldMult),
        );
        planet.stockpile[primary] = Math.min(cap, (planet.stockpile[primary] ?? 0) + gain1);

        if (planet.richness[secondary] >= 0.42 || rng.next() < planet.richness[secondary]) {
          const gain2 = Math.max(
            1,
            Math.round(planet.richness[secondary] * 1.4 * tierMult * drillsMult * faction.extractYieldMult),
          );
          planet.stockpile[secondary] = Math.min(cap, (planet.stockpile[secondary] ?? 0) + gain2);
        }
      } else if (planet.focus === 'refining') {
        let rawConsumed = 0;
        for (const r of RAW_RESOURCES) {
          const avail = planet.stockpile[r] ?? 0;
          if (avail > 0) {
            const take = Math.min(2 - rawConsumed, avail);
            planet.stockpile[r] = avail - take;
            rawConsumed += take;
            if (rawConsumed >= 2) break;
          }
        }
        const bestRich = Math.max(...RAW_RESOURCES.map((r) => planet.richness[r]));
        const rawMult = rawConsumed > 0 ? 1.45 : 0.75 + bestRich * 0.55;
        const supplyMult = 1 + planet.supplyBonus * 0.65;
        const gain = Math.max(
          1,
          Math.round(1.4 * tierMult * refiningTechMult * faction.scienceRefiningMult * supplyMult * rawMult),
        );
        planet.stockpile.alloys = Math.min(cap, (planet.stockpile.alloys ?? 0) + gain);

        const crGain = Math.round((4 + planet.colonyTier * 3) * faction.scienceRefiningMult);
        ownerPlayer.credits += crGain;
        ownerPlayer.stats.creditsEarned += crGain;
      } else if (planet.focus === 'science') {
        const rpGain = Number(
          ((2.0 + planet.colonyTier * 1.2) * faction.scienceRefiningMult).toFixed(1),
        );
        ownerPlayer.researchPoints += rpGain;
        if (rng.next() < 0.28 * tierMult * faction.scienceRefiningMult) {
          planet.stockpile.relics = Math.min(cap, (planet.stockpile.relics ?? 0) + 1);
        }

        // Science gently raises diplomatic assimilation on nearby rival worlds
        const assimGain =
          (planet.owner === 'solstice' ? 3.8 : 2.0) *
          planet.colonyTier *
          faction.scienceRefiningMult *
          assimilationMult;
        for (const other of state.planets) {
          if (other.owner === planet.owner) continue;
          if (!other.discovered && !other.probed) continue;
          if (other.owner === 'neutral' || other.owner === 'bandit') continue;
          const dist = Math.hypot(other.x - planet.x, other.y - planet.y);
          if (dist <= 1400) {
            other.assimilationProgress = Math.min(
              100,
              other.assimilationProgress + assimGain,
            );
          }
        }
      }
    }

    if (planet.focus === 'manufacturing') {
      const supplySpeed = 1 + planet.supplyBonus * 0.25;
      const craftPeriod = (mfgFast ? 20 : 32) / supplySpeed;
      planet.craftTimer += dt;
      if (planet.craftTimer >= craftPeriod) {
        planet.craftTimer -= craftPeriod;
        const tierBoost =
          (planet.colonyTier >= 2 ? 1 : 0) +
          (planet.colonyTier >= 3 || planet.supplyBonus >= 1.0 ? 1 : 0);
        const partTier = Math.min(4, Math.max(1, planet.ring + tierBoost));
        const rarityBonus = Math.min(
          0.45,
          (planet.colonyTier - 1) * 0.08 +
            Math.min(0.24, planet.supplyBonus * 0.14) +
            (mfgFast ? 0.14 : 0.04) +
            faction.lootRarityBonus,
        );
        const forcedSlot = rng.next() < 0.45 ? ('weapon' as const) : undefined;
        const part = generateShipPart(
          rng,
          nextId('part'),
          partTier,
          rarityBonus,
          forcedSlot,
        );
        planet.shopParts.push(part);
        if (planet.shopParts.length > 6) {
          planet.shopParts.sort((a, b) => partScore(b) - partScore(a));
          planet.shopParts.length = 6;
        }
        if (part.rarity === 'rare' || part.rarity === 'relic') {
          emit({
            kind: 'loot',
            text: `${planet.name} manufactured ${part.name} (${part.rarity.toUpperCase()}) for sale!`,
            sfx: 'loot',
            worldX: planet.x,
            worldY: planet.y,
          });
        }
      }
    }
  }
}

export function checkVictory(
  state: GameState,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (state.victoryAchieved) return;
  const local = state.players[state.localPlayerId];
  if (!local) return;

  const allOwned =
    state.planets.length > 0 &&
    state.planets.every((p) => p.owner === local.faction);
  if (allOwned) {
    state.victoryAchieved = true;
    emit({
      kind: 'colony',
      text: `All 18 worlds united under ${FACTIONS[local.faction].name}!`,
      sfx: 'victory',
      worldX: local.x,
      worldY: local.y,
    });
  }
}
