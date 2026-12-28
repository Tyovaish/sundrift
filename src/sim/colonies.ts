import {
  FACTIONS,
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
} from '../core/types';
import { revealFogAt } from './galaxyGen';
import { computeShipStats, generateShipPart, getCargoUsed } from './lootGen';
import { onPlanetCapturedForQuest } from './quests';

function hasTechLocal(state: GameState, techId: string): boolean {
  return state.unlockedTechs.includes(techId);
}

function findPlayerByFaction(
  state: GameState,
  faction: FactionId,
): PlayerShip | undefined {
  const local = state.players[state.localPlayerId];
  if (local && local.faction === faction) return local;
  return Object.values(state.players).find((p) => p.faction === faction);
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

  const cost = FACTIONS[player.faction].freeProbes ? 0 : PROBE_COST;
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
    text: `Survey probe launched toward ${planet.name}.`,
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
  planet.assimilationProgress = 0;

  const defMult = hasTechLocal(state, 'col_defense') ? 1.6 : 1.0;
  const maxDef = Math.round((100 + planet.ring * 45) * defMult);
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

  const defMult = hasTechLocal(state, 'col_defense') ? 1.6 : 1.0;
  planet.maxDefenseHp = Math.round(
    (100 + planet.ring * 45 + (planet.colonyTier - 1) * 70) * defMult,
  );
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

export function stripMinePlanet(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  if (!FACTIONS[player.faction].canStripMine) return false;
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet || !planet.probed || planet.stripMined) return false;
  if (
    planet.owner !== 'neutral' &&
    planet.owner !== player.faction &&
    planet.defenseHp > 0
  ) {
    return false;
  }

  const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
  if (dist > planet.orbitRadius + 45) return false;

  planet.stripMined = true;
  const stats = computeShipStats(player, state.unlockedTechs);

  let bestRes: 'silica' | 'helium' | 'aether' | 'biospice' = 'silica';
  let bestVal = -1;
  for (const r of RAW_RESOURCES) {
    if (planet.richness[r] > bestVal) {
      bestVal = planet.richness[r];
      bestRes = r;
    }
    planet.richness[r] = 0.15;
  }

  const rawBurst = Math.round(8 + planet.ring * 4);
  const alloyBurst = Math.round(2 + planet.ring);
  const creditBurst = 75 + planet.ring * 35;

  const freeSpace = Math.max(0, stats.cargoCapacity - getCargoUsed(player.cargo));
  const rawToCargo = Math.min(rawBurst, freeSpace);
  player.cargo[bestRes] = (player.cargo[bestRes] ?? 0) + rawToCargo;
  if (rawBurst > rawToCargo) {
    planet.stockpile[bestRes] = (planet.stockpile[bestRes] ?? 0) + (rawBurst - rawToCargo);
  }

  const freeAfter = Math.max(0, stats.cargoCapacity - getCargoUsed(player.cargo));
  const alloysToCargo = Math.min(alloyBurst, freeAfter);
  player.cargo.alloys = (player.cargo.alloys ?? 0) + alloysToCargo;
  if (alloyBurst > alloysToCargo) {
    planet.stockpile.alloys = (planet.stockpile.alloys ?? 0) + (alloyBurst - alloysToCargo);
  }

  player.credits += creditBurst;
  player.stats.creditsEarned += creditBurst;

  emit({
    kind: 'colony',
    text: `Strip-mined ${planet.name}: +${rawBurst} ${bestRes.toUpperCase()}, +${alloyBurst} ALY, +${creditBurst} CR.`,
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
    finalizeColonize(state, player, planet, 'culture', emit);
    return true;
  }

  const isSolstice = player.faction === 'solstice';
  const cost = isSolstice ? 75 : 125;
  if (player.credits < cost) return false;

  player.credits -= cost;
  const boost = isSolstice ? 60 : 40;
  planet.assimilationProgress = Math.min(100, planet.assimilationProgress + boost);

  if (planet.assimilationProgress >= 100) {
    finalizeColonize(state, player, planet, 'culture', emit);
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
  const cultureTechMult = hasTechLocal(state, 'col_culture') ? 1.25 : 1.0;
  const assimilationMult = hasTechLocal(state, 'col_culture') ? 2.0 : 1.0;
  const foundryFast = hasTechLocal(state, 'col_foundry');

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
      const cap = 45 * planet.colonyTier;

      if (planet.focus === 'extraction') {
        let bestRes: 'silica' | 'helium' | 'aether' | 'biospice' = 'silica';
        let bestRich = -1;
        for (const r of RAW_RESOURCES) {
          if (planet.richness[r] > bestRich) {
            bestRich = planet.richness[r];
            bestRes = r;
          }
        }
        const gain = Math.max(
          1,
          Math.round(bestRich * 2.2 * tierMult * drillsMult * faction.extractYieldMult),
        );
        planet.stockpile[bestRes] = Math.min(cap, (planet.stockpile[bestRes] ?? 0) + gain);
      } else if (planet.focus === 'industrial') {
        const gain = Math.max(1, Math.round(1 * tierMult * (drillsMult > 1 ? 1.25 : 1)));
        planet.stockpile.alloys = Math.min(cap, (planet.stockpile.alloys ?? 0) + gain);
      } else if (planet.focus === 'science') {
        const rpGain = Number(
          ((1.8 + planet.colonyTier * 1.1) * faction.scienceCultureMult).toFixed(1),
        );
        ownerPlayer.researchPoints += rpGain;
        if (rng.next() < 0.25 * tierMult) {
          planet.stockpile.relics = Math.min(cap, (planet.stockpile.relics ?? 0) + 1);
        }
      } else if (planet.focus === 'culture') {
        const crGain = Math.round(
          (7 + planet.colonyTier * 5) * faction.scienceCultureMult * cultureTechMult,
        );
        ownerPlayer.credits += crGain;
        ownerPlayer.stats.creditsEarned += crGain;

        // Culture projects peaceful assimilation onto nearby non-owned worlds
        const assimGain =
          (planet.owner === 'solstice' ? 4.2 : 2.2) *
          planet.colonyTier *
          assimilationMult;
        for (const other of state.planets) {
          if (other.owner === planet.owner) continue;
          if (!other.discovered && !other.probed) continue;
          const dist = Math.hypot(other.x - planet.x, other.y - planet.y);
          if (dist <= 1350) {
            other.assimilationProgress = Math.min(
              100,
              other.assimilationProgress + assimGain,
            );
          }
        }
      }
    }

    if (planet.focus === 'industrial') {
      const craftPeriod = foundryFast ? 22 : 36;
      planet.craftTimer += dt;
      if (planet.craftTimer >= craftPeriod) {
        planet.craftTimer -= craftPeriod;
        const partTier = Math.min(4, planet.ring + (planet.colonyTier >= 3 ? 1 : 0));
        const rarityBonus =
          (foundryFast ? 0.22 : 0.04) + faction.lootRarityBonus;
        const part = generateShipPart(rng, nextId('part'), partTier, rarityBonus);
        if (ownerPlayer.inventory.length < 36) {
          ownerPlayer.inventory.push(part);
          emit({
            kind: 'loot',
            text: `${planet.name} foundry fabricated ${part.name}.`,
            sfx: 'loot',
            worldX: planet.x,
            worldY: planet.y,
          });
        } else {
          planet.shopParts.push(part);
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
