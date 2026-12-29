import {
  addCargo,
  getPlayerCargoUsed,
  QUALITY_META,
  RESOURCES,
} from '../core/constants';
import { SeededRng } from '../core/rng';
import type {
  GameCommand,
  GameEvent,
  GameState,
  PartSlotType,
  PlayerId,
  PlayerShip,
} from '../core/types';
import {
  checkVictory,
  colonizePlanet,
  craftEquipmentBox,
  depositColonyCargo,
  launchProbe,
  setColonyFocus,
  tickColonies,
  tickColonyDeposit,
  tickColonyExtraction,
  tickProbes,
  toggleColonyDeposit,
  toggleColonyExtraction,
  toggleHarvestResource,
  upgradeColony,
  upgradePlanetDefense,
  upgradeResourceQualityAtColony,
} from './colonies';
import { tickCombat } from './combat';
import {
  executeHarvestConversion,
  executeTrade,
  getLocationById,
  sellAllCargo,
  sellShipPartAtStation,
  tickStationSell,
  toggleStationSell,
} from './economy';
import { createPlayerShip, revealFogAt } from './galaxyGen';
import {
  canEquipPart,
  computeShipStats,
  getPartSalvageYield,
} from './lootGen';
import {
  acceptPlanetQuest,
  claimPlanetQuest,
  tickQuests,
  trackQuest,
} from './quests';
import {
  attackRouteCourier,
  createRoute,
  deleteRoute,
  escortClearRaid,
  tickRoutes,
} from './routes';
import {
  buildRelayBeacon,
  fundScienceResearch,
  relayWarp,
  setScienceBranch,
  setScienceTarget,
} from './techTree';

export class GameEngine {
  private state: GameState;
  private rng: SeededRng;

  constructor(initialState: GameState) {
    this.state = initialState;
    this.rng = new SeededRng((initialState.seed + initialState.tick * 7919) >>> 0);
  }

  getState(): GameState {
    return this.state;
  }

  setPaused(paused: boolean): void {
    this.state.paused = paused;
  }

  private nextId = (prefix: string): string => {
    return `${prefix}_${this.state.nextEntitySeq++}`;
  };

  private makeEmitter(events: GameEvent[]) {
    return (ev: Omit<GameEvent, 'id' | 'time'>): void => {
      events.push({
        id: this.nextId('ev'),
        time: this.state.elapsed,
        ...ev,
      });
    };
  }

  addRemotePlayer(playerId: PlayerId, callsign: string): PlayerShip {
    const existing = this.state.players[playerId];
    if (existing) return existing;

    const home =
      this.state.planets.find((p) => p.owner === 'player') ??
      this.state.stations[0] ??
      this.state.planets[0];

    const angle = this.rng.range(0, Math.PI * 2);
    const spawnX = home
      ? home.x + Math.cos(angle) * (home.orbitRadius + 24)
      : 520;
    const spawnY = home
      ? home.y + Math.sin(angle) * (home.orbitRadius + 24)
      : 0;

    const ship = createPlayerShip(
      playerId,
      callsign,
      spawnX,
      spawnY,
      this.state.unlockedTechs,
    );

    const stats = computeShipStats(ship, this.state.unlockedTechs);
    while (ship.loadout.weapon.length < stats.weaponSlots) {
      ship.loadout.weapon.push(null);
    }
    while (ship.weaponCooldowns.length < stats.weaponSlots) {
      ship.weaponCooldowns.push(0);
    }
    while (ship.loadout.storage.length < stats.storageSlots) {
      ship.loadout.storage.push(null);
    }
    while (ship.loadout.utility.length < stats.utilitySlots) {
      ship.loadout.utility.push(null);
    }

    this.state.players[playerId] = ship;
    revealFogAt(this.state, ship.x, ship.y, stats.scanRadius);
    return ship;
  }

  dispatch(cmd: GameCommand): GameEvent[] {
    const events: GameEvent[] = [];
    const emit = this.makeEmitter(events);
    const player = this.state.players[cmd.playerId];
    if (!player) return events;

    switch (cmd.type) {
      case 'set_input': {
        player.input = {
          moveX: Number.isFinite(cmd.input.moveX) ? cmd.input.moveX : 0,
          moveY: Number.isFinite(cmd.input.moveY) ? cmd.input.moveY : 0,
          boost: Boolean(cmd.input.boost),
          focusEnemyId: cmd.input.focusEnemyId ?? null,
        };
        break;
      }

      case 'attack_ship': {
        const ship = this.state.enemies.find(
          (e) => e.id === cmd.shipId && e.hp > 0 && e.kind !== 'defense_ship',
        );
        if (ship) {
          ship.provoked = true;
          ship.disposition = 'hostile';
          ship.aiState = 'chasing';
          ship.loseInterestTimer = 0;
          ship.disengageCooldown = 0;
          player.input.focusEnemyId = ship.id;
          emit({
            kind: 'combat',
            text: `Engaging ${ship.name}!`,
            sfx: 'alert',
            worldX: ship.x,
            worldY: ship.y,
          });
        }
        break;
      }

      case 'attack_route': {
        const freighter = attackRouteCourier(
          this.state,
          player,
          cmd.routeId,
          this.nextId,
          this.rng,
          emit,
        );
        if (freighter) {
          player.input.focusEnemyId = freighter.id;
        }
        break;
      }

      case 'launch_probe': {
        launchProbe(this.state, player, cmd.planetId, this.nextId, emit);
        break;
      }

      case 'colonize_planet': {
        colonizePlanet(
          this.state,
          player,
          cmd.planetId,
          cmd.focus,
          cmd.harvestResource,
          emit,
        );
        break;
      }

      case 'set_colony_focus': {
        setColonyFocus(this.state, player, cmd.planetId, cmd.focus, emit);
        break;
      }

      case 'toggle_harvest_resource': {
        toggleHarvestResource(this.state, player, cmd.planetId, cmd.resourceId, emit);
        break;
      }

      case 'upgrade_colony': {
        upgradeColony(this.state, player, cmd.planetId, emit);
        break;
      }

      case 'upgrade_planet_defense': {
        upgradePlanetDefense(
          this.state,
          player,
          cmd.planetId,
          this.nextId,
          this.rng,
          emit,
        );
        break;
      }

      case 'toggle_extraction': {
        toggleColonyExtraction(this.state, player, cmd.planetId, emit);
        break;
      }

      case 'toggle_deposit': {
        toggleColonyDeposit(this.state, player, cmd.planetId, emit);
        break;
      }

      case 'toggle_station_sell': {
        toggleStationSell(this.state, player, cmd.stationId, emit);
        break;
      }

      case 'deposit_colony_cargo': {
        depositColonyCargo(
          this.state,
          player,
          cmd.planetId,
          cmd.resourceId,
          cmd.quality,
          cmd.amount,
          emit,
        );
        break;
      }

      case 'craft_equipment_box': {
        craftEquipmentBox(
          this.state,
          player,
          cmd.planetId,
          cmd.slot,
          cmd.quality,
          cmd.useQuantumRelic,
          this.rng,
          this.nextId,
          emit,
        );
        break;
      }

      case 'upgrade_resource_quality': {
        upgradeResourceQualityAtColony(
          this.state,
          player,
          cmd.planetId,
          cmd.resourceId,
          cmd.fromQuality,
          cmd.batches ?? 1,
          emit,
        );
        break;
      }

      case 'buy_harvest_conversion': {
        executeHarvestConversion(
          this.state,
          player,
          cmd.planetId,
          cmd.resourceId,
          cmd.bidTier,
          cmd.amount,
          this.rng,
          emit,
        );
        break;
      }

      case 'trade_resource': {
        executeTrade(
          this.state,
          player,
          cmd.locationId,
          cmd.resourceId,
          cmd.amount,
          cmd.action,
          emit,
          cmd.quality,
        );
        break;
      }

      case 'sell_all_cargo': {
        sellAllCargo(this.state, player, cmd.locationId, emit);
        break;
      }

      case 'repair_ship': {
        if (!player.alive) break;
        const loc = getLocationById(this.state, cmd.locationId);
        if (!loc) break;
        if (Math.hypot(player.x - loc.x, player.y - loc.y) > loc.orbitRadius + 55) {
          break;
        }
        if ('biome' in loc && loc.owner === 'bandit' && loc.defenseHp > 0) {
          break;
        }
        const stats = computeShipStats(player, this.state.unlockedTechs);
        const missingHp = Math.max(0, stats.maxHp - player.hp);
        const cost = Math.ceil(missingHp * 0.6);
        if (missingHp <= 0.5 && player.shield >= stats.maxShield - 0.5) break;

        if (player.credits >= cost) {
          player.credits -= cost;
          player.hp = stats.maxHp;
          player.shield = stats.maxShield;
          emit({
            kind: 'info',
            text: `Hull repaired to 100% at ${loc.name} (-${cost} CR).`,
            sfx: 'trade',
            worldX: loc.x,
            worldY: loc.y,
          });
        } else if (player.credits > 0) {
          const affordableHp = player.credits / 0.6;
          player.hp = Math.min(stats.maxHp, player.hp + affordableHp);
          const spent = player.credits;
          player.credits = 0;
          emit({
            kind: 'info',
            text: `Partial hull repair at ${loc.name} (-${spent} CR).`,
            sfx: 'trade',
            worldX: loc.x,
            worldY: loc.y,
          });
        }
        break;
      }

      case 'equip_part': {
        const invIdx = player.inventory.findIndex((p) => p.id === cmd.partId);
        if (invIdx === -1) break;
        const part = player.inventory[invIdx];

        const energyCheck = canEquipPart(
          player,
          this.state.unlockedTechs,
          part,
          cmd.slotIndex,
        );
        if (!energyCheck.ok) {
          emit({
            kind: 'alert',
            text: `Exceeds ship energy (${energyCheck.resultingEnergy}/${energyCheck.maxEnergy}⚡). Unequip a module or upgrade Ship Tech.`,
            sfx: 'alert',
          });
          break;
        }

        const stats = computeShipStats(player, this.state.unlockedTechs);
        const maxSlots =
          part.slot === 'weapon'
            ? stats.weaponSlots
            : part.slot === 'storage'
              ? stats.storageSlots
              : part.slot === 'utility'
                ? stats.utilitySlots
                : 1;

        const arr = player.loadout[part.slot];
        while (arr.length < maxSlots) arr.push(null);

        let targetIdx = 0;
        if (
          cmd.slotIndex !== undefined &&
          cmd.slotIndex >= 0 &&
          cmd.slotIndex < maxSlots
        ) {
          targetIdx = cmd.slotIndex;
        } else {
          const emptyIdx = arr.findIndex((x, idx) => idx < maxSlots && x === null);
          targetIdx = emptyIdx !== -1 ? emptyIdx : 0;
        }

        const prev = arr[targetIdx];
        player.inventory.splice(invIdx, 1);
        if (prev) {
          player.inventory.push(prev);
        }
        arr[targetIdx] = part;

        const updatedStats = computeShipStats(player, this.state.unlockedTechs);
        player.hp = Math.min(updatedStats.maxHp, player.hp);
        player.shield = Math.min(updatedStats.maxShield, player.shield);
        player.fuel = Math.min(updatedStats.fuelMax, player.fuel);

        emit({
          kind: 'loot',
          text: `Equipped ${part.name}.`,
          sfx: 'loot',
        });
        break;
      }

      case 'unequip_part': {
        const slot: PartSlotType = cmd.slot;
        const arr = player.loadout[slot];
        if (cmd.slotIndex < 0 || cmd.slotIndex >= arr.length) break;
        const prev = arr[cmd.slotIndex];
        if (!prev) break;

        // Unequipped items occupy 1 cargo slot — ensure ship has capacity after removing this module
        const currentStats = computeShipStats(player, this.state.unlockedTechs);
        const projectedCap = currentStats.cargoCapacity - (prev.stats.cargoCapacity ?? 0);
        if (getPlayerCargoUsed(player) + 1 > projectedCap) {
          emit({
            kind: 'alert',
            text: `Not enough cargo space to unequip ${prev.name} (items count as cargo).`,
            sfx: 'alert',
          });
          break;
        }

        arr[cmd.slotIndex] = null;
        player.inventory.push(prev);

        const updatedStats = computeShipStats(player, this.state.unlockedTechs);
        player.hp = Math.min(updatedStats.maxHp, player.hp);
        player.shield = Math.min(updatedStats.maxShield, player.shield);
        player.fuel = Math.min(updatedStats.fuelMax, player.fuel);

        emit({
          kind: 'info',
          text: `Unequipped ${prev.name} into cargo hold.`,
        });
        break;
      }

      case 'scrap_part': {
        // On-ship Salvage strictly breaks down equipment into resources (NOT credits!)
        const idx = player.inventory.findIndex((p) => p.id === cmd.partId);
        if (idx === -1) break;
        const [part] = player.inventory.splice(idx, 1);
        const yieldSpec = getPartSalvageYield(part);
        const stats = computeShipStats(player, this.state.unlockedTechs);
        // Removing part freed 1 slot; clamp salvaged resources into available cargo space
        let freeSpace = Math.max(0, stats.cargoCapacity - getPlayerCargoUsed(player));
        const alloyAdd = Math.min(freeSpace, yieldSpec.alloyQty);
        freeSpace -= alloyAdd;
        const baseAdd = Math.min(freeSpace, yieldSpec.baseQty);

        if (alloyAdd > 0) {
          addCargo(player.cargo, 'alloys', alloyAdd, yieldSpec.quality);
        }
        if (baseAdd > 0) {
          addCargo(player.cargo, yieldSpec.baseRes, baseAdd, yieldSpec.quality);
        }

        const qTag = `[${QUALITY_META[yieldSpec.quality].short}]`;
        const partsText = [
          baseAdd > 0 ? `+${baseAdd} ${RESOURCES[yieldSpec.baseRes].short}${qTag}` : '',
          alloyAdd > 0 ? `+${alloyAdd} ALY${qTag}` : '',
        ]
          .filter(Boolean)
          .join(', ');

        emit({
          kind: 'info',
          text: `Salvaged ${part.name} → ${partsText || 'hold full'}.`,
          sfx: 'trade',
        });
        break;
      }

      case 'sell_part': {
        sellShipPartAtStation(this.state, player, cmd.locationId, cmd.partId, emit);
        break;
      }

      case 'buy_shop_part': {
        const loc = getLocationById(this.state, cmd.locationId);
        if (!loc) break;
        if (Math.hypot(player.x - loc.x, player.y - loc.y) > loc.orbitRadius + 55) {
          break;
        }
        if ('biome' in loc && loc.owner === 'bandit' && loc.defenseHp > 0) {
          break;
        }
        const idx = loc.shopParts.findIndex((p) => p.id === cmd.partId);
        if (idx === -1) break;
        const part = loc.shopParts[idx];
        const stats = computeShipStats(player, this.state.unlockedTechs);
        if (getPlayerCargoUsed(player) >= stats.cargoCapacity) {
          emit({
            kind: 'alert',
            text: `Cargo hold full (${getPlayerCargoUsed(player)}/${stats.cargoCapacity}) — free 1 slot to buy ${part.name}.`,
            sfx: 'alert',
          });
          break;
        }
        if (player.credits < part.value) break;

        player.credits -= part.value;
        loc.shopParts.splice(idx, 1);
        player.inventory.push(part);
        emit({
          kind: 'loot',
          text: `Purchased ${part.name} at ${loc.name} (-${part.value} CR).`,
          sfx: 'trade',
          worldX: loc.x,
          worldY: loc.y,
        });
        break;
      }

      case 'create_route': {
        createRoute(
          this.state,
          player,
          cmd.kind,
          cmd.fromPlanetId,
          cmd.toPlanetId,
          cmd.resourceId,
          this.nextId,
          emit,
          cmd.quality,
        );
        break;
      }

      case 'delete_route': {
        deleteRoute(this.state, cmd.routeId, emit);
        break;
      }

      case 'escort_clear_raid': {
        escortClearRaid(this.state, player, cmd.routeId, emit);
        break;
      }

      case 'set_science_branch': {
        setScienceBranch(this.state, player, cmd.planetId, cmd.branch, emit);
        break;
      }

      case 'set_science_target': {
        setScienceTarget(this.state, player, cmd.planetId, cmd.techId, emit);
        break;
      }

      case 'fund_science_research': {
        fundScienceResearch(this.state, player, cmd.planetId, cmd.amount, emit);
        break;
      }

      case 'build_relay': {
        buildRelayBeacon(this.state, player, cmd.planetId, emit);
        break;
      }

      case 'relay_warp': {
        relayWarp(this.state, player, cmd.targetLocationId, emit);
        break;
      }

      case 'accept_planet_quest': {
        acceptPlanetQuest(this.state, player, cmd.planetId, emit);
        break;
      }

      case 'claim_planet_quest': {
        claimPlanetQuest(
          this.state,
          player,
          cmd.planetId,
          this.rng,
          this.nextId,
          emit,
        );
        break;
      }

      case 'track_quest': {
        trackQuest(this.state, cmd.questId);
        break;
      }

      case 'dismiss_death': {
        player.lastDeathLostCargo = null;
        player.lastDeathLostEquipment = [];
        player.deathModalPending = false;
        break;
      }

      case 'dismiss_victory': {
        this.state.victoryDismissed = true;
        break;
      }
    }

    return events;
  }

  step(rawDt: number): GameEvent[] {
    if (this.state.paused) return [];

    const dt = Math.min(0.05, Math.max(0, rawDt));
    if (dt <= 0) return [];

    const events: GameEvent[] = [];
    const emit = this.makeEmitter(events);

    this.state.tick += 1;
    this.state.elapsed += dt;

    tickCombat(this.state, dt, this.rng, this.nextId, emit);
    tickProbes(this.state, dt, this.nextId, this.rng, emit);
    tickColonies(this.state, dt, this.rng, this.nextId, emit);
    tickColonyExtraction(this.state, dt, emit);
    tickColonyDeposit(this.state, dt, emit);
    tickStationSell(this.state, dt, emit);
    tickRoutes(this.state, dt, this.nextId, this.rng, emit);
    tickQuests(this.state, this.rng, this.nextId, emit);
    checkVictory(this.state, emit);

    return events;
  }
}
