import { describe, expect, it } from 'vitest';
import {
  PLANET_DEFENSE_LEVELS,
  addCargo,
  createPlayerFaction,
  getResourceCount,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import type { ShipPart } from '../src/core/types';
import { getPlanetDefenseUpgradeCost } from '../src/sim/colonies';
import {
  createDreadnoughtShip,
  createEnemyShip,
  createPackSquad,
  createScoutShip,
  getEffectiveVisionRadius,
  spawnPlanetMines,
} from '../src/sim/enemyFactory';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import { computeShipStats, getCargoUsed } from '../src/sim/lootGen';
import { createWorldEvent } from '../src/sim/worldEvents';

function makeFaction() {
  return createPlayerFaction('Solaris Vanguard', 'sunburst');
}

describe('SUNDRIFT Enemy & Planetary Defense Mechanics', () => {
  describe('Manual Cargo Extraction Mercenary Heat & Cap', () => {
    it('builds bounded heat on manual extraction, decays heat in open space, and caps active mercenaries at <= 2', () => {
      const state = createInitialGameState(makeFaction(), 2001);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.patrolSpawnCooldown = 9999;

      const homeworld = state.planets[0];
      addCargo(homeworld.stockpile, 'silica', 20, 'normal');

      player.x = homeworld.x + homeworld.orbitRadius * 0.6;
      player.y = homeworld.y;

      engine.dispatch({
        type: 'toggle_extraction',
        playerId: player.id,
        planetId: homeworld.id,
      });
      expect(player.extractingPlanetId).toBe(homeworld.id);
      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
      }

      const unitsPickedUp = getCargoUsed(player.cargo);
      expect(unitsPickedUp).toBeGreaterThan(0);
      expect(player.mercenaryHeat / unitsPickedUp).toBeLessThanOrEqual(0.05);

      // Move to open space while holding cargo; heat decays
      player.x = homeworld.x + 700;
      player.y = homeworld.y;
      addCargo(player.cargo, 'alloys', 6, 'normal');
      player.mercenaryHeat = 0.6;

      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
      }
      expect(player.mercenaryHeat).toBeLessThan(0.6);

      // Pre-seed 2 active mercenaries and verify cap prevents a 3rd from spawning
      for (let i = 0; i < 2; i++) {
        state.enemies.push(
          createEnemyShip({
            id: `existing_merc_${i}`,
            name: 'Mercenary Interceptor',
            kind: 'mercenary',
            faction: 'bandit',
            disposition: 'hostile',
            provoked: false,
            aiState: 'chasing',
            x: player.x + 800 + i * 50,
            y: player.y + 800,
            angle: 0,
            hp: 120,
            maxShield: 40,
            speed: 0,
            damage: 0,
            range: 200,
            fireRate: 1,
            fireCooldown: 99,
            tier: 2,
            homeX: player.x + 800,
            homeY: player.y + 800,
            stolenCargo: [],
          }),
        );
      }

      player.mercenaryHeat = 0.99;
      for (let i = 0; i < 600; i++) {
        if (player.mercenaryHeat < 0.9) player.mercenaryHeat = 0.99;
        engine.step(0.05);
      }

      const mercs = state.enemies.filter((e) => e.kind === 'mercenary');
      expect(mercs.length).toBeLessThanOrEqual(2);
    });
  });

  describe('Visibility Circles & Lose-Interest AI', () => {
    it('ignores players outside visionRadius, chases inside visionRadius, and returns (clearing provoked) after > 2.2s outside disengage range', () => {
      const state = createInitialGameState(makeFaction(), 2002);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const patroller = createEnemyShip({
        id: 'patrol_vis_1',
        name: 'Dusk Raider',
        kind: 'bandit',
        enemyClass: 'standard',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: false,
        visionRadius: 310,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 150,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 300,
        fireRate: 1,
        fireCooldown: 99,
        tier: 2,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [patroller];

      const visionR = getEffectiveVisionRadius(patroller, player, state.unlockedTechs);
      expect(visionR).toBe(310);

      player.x = patroller.x + visionR + 60;
      player.y = patroller.y;
      for (let i = 0; i < 20; i++) engine.step(0.05);
      expect(patroller.aiState).toBe('patrol');

      player.x = patroller.x + visionR - 40;
      player.y = patroller.y;
      engine.step(0.05);
      expect(patroller.aiState).toBe('chasing');

      patroller.provoked = true;
      player.x = patroller.x + 490;
      player.y = patroller.y;

      for (let i = 0; i < 20; i++) engine.step(0.05);
      expect(patroller.aiState).toBe('chasing');

      for (let i = 0; i < 28; i++) engine.step(0.05);
      expect(patroller.aiState).toBe('returning');
      expect(patroller.provoked).toBe(false);
    });
  });

  describe('Stealth Equipment Shrinks Enemy Circles', () => {
    it('lowers stats.stealthFactor and getEffectiveVisionRadius so stealthed players avoid aggro at distances that alert unstealthed players', () => {
      const state = createInitialGameState(makeFaction(), 2003);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const raider = createEnemyShip({
        id: 'raider_stealth_test',
        name: 'Dusk Raider',
        kind: 'bandit',
        enemyClass: 'standard',
        faction: 'bandit',
        disposition: 'hostile',
        visionRadius: 310,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 150,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 300,
        fireRate: 1,
        fireCooldown: 99,
        tier: 2,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [raider];

      const cloakUtility: ShipPart = {
        id: 'cloak_emitter_test',
        name: 'Cloak Emitter Mk.3',
        slot: 'utility',
        rarity: 'rare',
        tier: 3,
        energyCost: 2,
        stats: { stealthReduction: 0.25, scanRadius: 80 },
        value: 300,
      };
      const whisperHull: ShipPart = {
        id: 'whisper_hull_test',
        name: 'Whisper Ceramic Plating Mk.2',
        slot: 'hull',
        rarity: 'uncommon',
        tier: 2,
        energyCost: 2,
        stats: { maxHp: 30, maxShield: 15, stealthReduction: 0.15 },
        value: 220,
      };
      player.inventory.push(cloakUtility, whisperHull);

      engine.dispatch({ type: 'equip_part', playerId: player.id, partId: cloakUtility.id });
      engine.dispatch({ type: 'equip_part', playerId: player.id, partId: whisperHull.id });

      const stealthedStats = computeShipStats(player, state.unlockedTechs);
      const stealthedVision = getEffectiveVisionRadius(raider, player, state.unlockedTechs);
      expect(stealthedStats.stealthFactor).toBe(0.6);
      expect(stealthedVision).toBe(Math.round(310 * 0.6));

      player.x = raider.x + 240;
      player.y = raider.y;
      for (let i = 0; i < 10; i++) engine.step(0.05);
      expect(raider.aiState).toBe('patrol');

      engine.dispatch({ type: 'unequip_part', playerId: player.id, slot: 'utility', slotIndex: 0 });
      engine.dispatch({ type: 'unequip_part', playerId: player.id, slot: 'hull', slotIndex: 0 });
      engine.step(0.05);
      expect(raider.aiState).toBe('chasing');
    });
  });

  describe('Contraband Detection by Friendly Patrols', () => {
    it('keeps friendly scanner peaceful at 0 contraband, turns hostile when carrying contraband, and reverts on escape', () => {
      const state = createInitialGameState(makeFaction(), 2004);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const scannerShip = createEnemyShip({
        id: 'friendly_scanner_1',
        name: 'Sector Customs Cruiser',
        kind: 'patrol',
        faction: 'neutral',
        disposition: 'friendly',
        provoked: false,
        contrabandScanner: true,
        visionRadius: 300,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 140,
        maxShield: 30,
        speed: 0,
        damage: 10,
        range: 280,
        fireRate: 1,
        fireCooldown: 99,
        tier: 2,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [scannerShip];

      player.x = scannerShip.x + 200;
      player.y = scannerShip.y;
      player.cargo.contraband = 0;
      for (let i = 0; i < 15; i++) engine.step(0.05);
      expect(scannerShip.disposition).toBe('friendly');

      player.cargo.contraband = 3;
      engine.step(0.05);
      expect(scannerShip.disposition).toBe('hostile');
      expect(scannerShip.contrabandAggro).toBe(true);

      player.x = scannerShip.x + 480;
      player.y = scannerShip.y;
      for (let i = 0; i < 50; i++) engine.step(0.05);
      expect(scannerShip.aiState).toBe('returning');
      expect(scannerShip.disposition).toBe('friendly');
      expect(scannerShip.contrabandAggro).toBe(false);
    });
  });

  describe('Planetary Defense Investment, Turrets & Defense Spaceships (Lv 0-4)', () => {
    it('upgrades defenses Lv 1-4 (turrets, 4 friendly mines at Lv 3, 1 defense ship at Lv 3, 2 defense ships at Lv 4) and autonomously clears trade route raiders without mercenaries', () => {
      const state = createInitialGameState(makeFaction(), 2005);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.patrolSpawnCooldown = 9999;
      state.raidCooldown = 9999;
      player.weaponCooldowns = [999];

      const targetPlanet = state.planets.find((p) => p.owner === 'neutral' && p.ring === 2)!;
      targetPlanet.probed = true;
      targetPlanet.discovered = true;
      player.credits = 10000;
      addCargo(player.cargo, 'alloys', 80, 'normal');
      addCargo(player.cargo, 'relics', 10);
      player.x = targetPlanet.x + targetPlanet.orbitRadius + 300;
      player.y = targetPlanet.y;

      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: targetPlanet.id,
        focus: 'harvesting',
      });
      expect(targetPlanet.owner).toBe('player');
      expect(targetPlanet.defenseLevel).toBe(0);

      // Lv 1 turret destroys nearby raider
      const raider = createEnemyShip({
        id: 'colony_raider',
        name: 'Dust Skiff',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        x: targetPlanet.x + targetPlanet.orbitRadius * 1.3,
        y: targetPlanet.y,
        angle: 0,
        hp: 30,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 200,
        fireRate: 1,
        fireCooldown: 99,
        tier: 1,
        homeX: targetPlanet.x,
        homeY: targetPlanet.y,
      });
      state.enemies = [raider];

      const lv1Cost = getPlanetDefenseUpgradeCost(targetPlanet);
      const creditsBeforeLv1 = player.credits;
      const alloysBeforeLv1 = getResourceCount(player.cargo, 'alloys');
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });
      expect(targetPlanet.defenseLevel).toBe(1);
      expect(player.credits).toBe(creditsBeforeLv1 - lv1Cost.credits);
      expect(getResourceCount(player.cargo, 'alloys')).toBe(alloysBeforeLv1 - lv1Cost.alloys);

      for (let i = 0; i < 80; i++) {
        engine.step(0.05);
        if (raider.hp <= 0) break;
      }
      expect(state.enemies.find((e) => e.id === 'colony_raider')).toBeUndefined();

      // Upgrade Lv 2 -> Lv 3 -> spawns 4 friendly mines + 1 Defense Ship
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });
      expect(targetPlanet.defenseLevel).toBe(2);

      expect(PLANET_DEFENSE_LEVELS[3].deploysFriendlyMines).toBe(true);
      expect(PLANET_DEFENSE_LEVELS[3].defenseShips).toBe(1);
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });
      expect(targetPlanet.defenseLevel).toBe(3);
      expect(
        state.mines.filter((m) => m.planetId === targetPlanet.id && m.owner === 'player'),
      ).toHaveLength(4);
      expect(
        state.enemies.filter((e) => e.kind === 'defense_ship' && e.homePlanetId === targetPlanet.id),
      ).toHaveLength(1);

      // Upgrade Lv 4 -> deploys 2nd Defense Ship (total 2)
      expect(PLANET_DEFENSE_LEVELS[4].defenseShips).toBe(2);
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });
      expect(targetPlanet.defenseLevel).toBe(4);
      expect(
        state.enemies.filter((e) => e.kind === 'defense_ship' && e.homePlanetId === targetPlanet.id),
      ).toHaveLength(2);

      // Create a route from targetPlanet -> station and disrupt it with a route raider
      const station = state.stations[0];
      station.discovered = true;
      state.unlockedTechs.push('col_logistics');
      engine.dispatch({
        type: 'create_route',
        playerId: player.id,
        fromPlanetId: targetPlanet.id,
        toPlanetId: station.id,
        resourceId: 'silica',
      });
      const route = state.routes[0];
      route.disrupted = true;
      const routeRaider = createEnemyShip({
        id: 'route_raider_test',
        name: 'Lane Raider',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        routeRaidId: route.id,
        x: targetPlanet.x + 360,
        y: targetPlanet.y,
        angle: Math.PI,
        hp: 40,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 200,
        fireRate: 1,
        fireCooldown: 99,
        tier: 1,
        homeX: targetPlanet.x + 360,
        homeY: targetPlanet.y,
      });
      state.enemies.push(routeRaider);

      // Move player far away so ONLY planetary defense ships can clear the route raider
      player.x = targetPlanet.x - 1800;
      player.y = targetPlanet.y;

      for (let i = 0; i < 240; i++) {
        engine.step(0.05);
        if (!route.disrupted) break;
      }

      // Defense ships autonomously flew out, destroyed the route raider, and restored the route!
      expect(state.enemies.find((e) => e.id === 'route_raider_test')).toBeUndefined();
      expect(route.disrupted).toBe(false);
    });
  });

  describe('Enemy Classes (Scout, Pack, Dreadnought with Breakable Parts)', () => {
    it('creates fast low-HP scout ships via createScoutShip', () => {
      const rng = new SeededRng(2006);
      let seq = 1;
      const scout = createScoutShip(rng, (p) => `${p}_${seq++}`, 1, 1000, 1000);
      expect(scout.enemyClass).toBe('scout');
      expect(scout.speed).toBeGreaterThanOrEqual(200);
      expect(scout.maxHp).toBeLessThanOrEqual(70);
    });

    it('creates 3 pack ships sharing a squadId and alerts the entire squad when one spots the player', () => {
      const state = createInitialGameState(makeFaction(), 2007);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const rng = new SeededRng(2007);
      let seq = 1;
      const squad = createPackSquad(rng, (p) => `${p}_${seq++}`, 2, 2000, 0, { x: 2500, y: 0 }, 3);
      expect(squad).toHaveLength(3);
      for (const ship of squad) ship.speed = 0;

      const visionR = getEffectiveVisionRadius(squad[0], player, state.unlockedTechs);
      squad[0].x = 2000;
      squad[0].y = 0;
      squad[1].x = 2120;
      squad[1].y = 0;
      squad[2].x = 2150;
      squad[2].y = 40;
      player.x = squad[0].x - (visionR - 30);
      player.y = 0;

      state.enemies = squad;
      engine.step(0.05);
      expect(squad[0].aiState).toBe('chasing');
      expect(squad[1].aiState).toBe('chasing');
      expect(squad[2].aiState).toBe('chasing');
    });

    it('breaks Dreadnought parts across HP thresholds, drops salvage, reduces damage/speed, and disables missiles & AoE shield', () => {
      const state = createInitialGameState(makeFaction(), 2008);
      state.unlockedTechs.push('ring_2_drive', 'ring_3_drive', 'ring_4_drive');
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      state.lootDrops = [];

      const rng = new SeededRng(2008);
      let seq = 1;
      const dread = createDreadnoughtShip(rng, (p) => `${p}_${seq++}`, 3, 2200, 0);

      const initialDamage = dread.damage;
      const initialSpeed = dread.speed;
      dread.speed = 0;
      dread.fireCooldown = 999;
      state.enemies = [dread];

      player.loadout.weapon[0] = {
        id: 'test_dread_cracker',
        name: 'Test Cannon',
        slot: 'weapon',
        rarity: 'rare',
        tier: 3,
        energyCost: 4,
        weaponArchetype: 'pulse',
        stats: { damage: 25, fireRate: 6, range: 450, projectileSpeed: 900 },
        value: 200,
      };
      player.x = dread.x - 160;
      player.y = dread.y;

      for (let i = 0; i < 220; i++) {
        dread.fireCooldown = 999;
        dread.shieldCooldown = 99;
        engine.step(0.05);
        if (dread.breakableParts?.every((p) => p.broken)) break;
      }

      expect(dread.hp).toBeGreaterThan(0);
      expect(dread.breakableParts?.every((p) => p.broken)).toBe(true);
      expect(state.lootDrops.length).toBeGreaterThanOrEqual(4);
      expect(dread.damage).toBeLessThan(initialDamage);
      expect(dread.weaponArchetype).toBe('pulse');
      expect(dread.aoeShieldRadius).toBe(0);
      expect(dread.speed).toBeLessThan(initialSpeed);
    });
  });

  describe('Enemy Homing Missiles & AoE Shield & Proximity Mines', () => {
    it('actively turns enemy missile velocity vector toward a moving player', () => {
      const state = createInitialGameState(makeFaction(), 2009);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const launcher = createEnemyShip({
        id: 'missile_raider',
        name: 'Missile Raider',
        kind: 'bandit',
        weaponArchetype: 'missile',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: true,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 200,
        maxShield: 0,
        speed: 0,
        damage: 15,
        range: 500,
        fireRate: 0.2,
        fireCooldown: 0,
        tier: 2,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [launcher];

      player.x = 2260;
      player.y = 0;
      engine.dispatch({
        type: 'set_input',
        playerId: player.id,
        input: { moveX: 0, moveY: 1, boost: true, focusEnemyId: null },
      });

      let missileId: string | null = null;
      let initialAngle = 0;
      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
        const m = state.projectiles.find((p) => !p.fromPlayer && p.archetype === 'missile');
        if (m) {
          missileId = m.id;
          initialAngle = Math.atan2(m.vy, m.vx);
          break;
        }
      }
      expect(missileId).not.toBeNull();

      for (let i = 0; i < 10; i++) engine.step(0.05);
      const tracked = state.projectiles.find((p) => p.id === missileId);
      expect(tracked).toBeDefined();
      expect(Math.atan2(tracked!.vy, tracked!.vx)).toBeGreaterThan(initialAngle + 0.1);
    });

    it('damages player inside aoeShieldRadius while enemy.shield > 0 and stops when shield === 0', () => {
      const state = createInitialGameState(makeFaction(), 2010);
      state.unlockedTechs.push('ring_2_drive', 'ring_3_drive', 'ring_4_drive');
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const aoeShip = createEnemyShip({
        id: 'aoe_ship',
        name: 'Aegis Raider',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: true,
        aoeShieldRadius: 120,
        aoeShieldDps: 20,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 200,
        maxShield: 60,
        speed: 0,
        damage: 0,
        range: 200,
        fireRate: 0.5,
        fireCooldown: 999,
        tier: 2,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [aoeShip];
      player.x = aoeShip.x + 80;
      player.y = aoeShip.y;
      const startPool = player.shield + player.hp;

      for (let i = 0; i < 20; i++) {
        aoeShip.fireCooldown = 999;
        engine.step(0.05);
      }
      expect(player.shield + player.hp).toBeLessThan(startPool - 10);

      aoeShip.shield = 0;
      aoeShip.shieldCooldown = 99;
      const shieldBeforeZero = player.shield;
      const hpBeforeZero = player.hp;
      for (let i = 0; i < 20; i++) {
        aoeShip.fireCooldown = 999;
        aoeShip.shieldCooldown = 99;
        engine.step(0.05);
      }
      expect(player.shield).toBe(shieldBeforeZero);
      expect(player.hp).toBe(hpBeforeZero);
    });

    it('arms hostile proximity mines on player without top status toasts and arms friendly mines on hostiles only', () => {
      const state = createInitialGameState(makeFaction(), 2011);
      state.unlockedTechs.push('ring_2_drive', 'ring_3_drive', 'ring_4_drive');
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const rng = new SeededRng(2011);
      let seq = 1;
      const nextId = (p: string): string => `${p}_${seq++}`;
      const neutralPlanet = state.planets.find((p) => p.owner === 'neutral' && p.ring === 2)!;

      const [mine] = spawnPlanetMines(state, neutralPlanet, 'bandit', 1, rng, nextId);
      mine.orbitSpeed = 0;

      player.x = mine.x + 30;
      player.y = mine.y;
      const armEvents = engine.step(0.05);
      expect(mine.armed).toBe(true);
      expect(armEvents.every((e) => !e.text || e.suppressToast)).toBe(true);

      const poolBefore = player.shield + player.hp;
      let sawUnsuppressedMineToast = false;
      for (let i = 0; i < 65; i++) {
        const evs = engine.step(0.05);
        if (evs.some((e) => e.text && !e.suppressToast)) {
          sawUnsuppressedMineToast = true;
        }
        if (state.mines.length === 0) break;
      }
      expect(state.mines).toHaveLength(0);
      expect(player.shield + player.hp).toBeLessThan(poolBefore);
      expect(sawUnsuppressedMineToast).toBe(false);

      // Friendly mine ignores player, arms on hostile
      const homeworld = state.planets[0];
      const [friendlyMine] = spawnPlanetMines(state, homeworld, 'player', 1, rng, nextId);
      friendlyMine.orbitSpeed = 0;
      player.x = friendlyMine.x + 15;
      player.y = friendlyMine.y;
      for (let i = 0; i < 10; i++) engine.step(0.05);
      expect(friendlyMine.armed).toBe(false);

      player.x = homeworld.x + 600;
      const hostile = createEnemyShip({
        id: 'mine_victim',
        name: 'Dusk Raider',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        x: friendlyMine.x + 25,
        y: friendlyMine.y,
        angle: 0,
        hp: 150,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 200,
        fireRate: 1,
        fireCooldown: 99,
        tier: 2,
        homeX: friendlyMine.x + 25,
        homeY: friendlyMine.y,
      });
      state.enemies = [hostile];
      engine.step(0.05);
      expect(friendlyMine.armed).toBe(true);
    });
  });

  describe('Death Despawn Preserves Named Raider World Events', () => {
    it('resets a named_raider event to uninvestigated when its boss is despawned on player death and respawns on return', () => {
      const state = createInitialGameState(makeFaction(), 2013);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.worldEvents = [];
      state.patrolSpawnCooldown = 9999;
      state.eventSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const rng = new SeededRng(2013);
      const ev = createWorldEvent(state, rng, () => 'ev-test-raider', {
        kind: 'named_raider',
        ring: 1,
      });
      expect(ev.kind).toBe('named_raider');
      state.worldEvents.push(ev);
      expect(ev.phase).toBe('uninvestigated');

      // Fly within 420u to reveal & spawn Named Raider boss
      player.x = ev.x + 250;
      player.y = ev.y;
      engine.step(0.05);
      expect(ev.phase).toBe('active');
      expect(ev.raiderShipId).toBeDefined();

      const boss = state.enemies.find((e) => e.id === ev.raiderShipId)!;
      expect(boss).toBeDefined();
      expect(boss.eventId).toBe(ev.id);

      player.hp = 1;
      player.shield = 0;
      boss.x = player.x + 50;
      boss.y = player.y;
      boss.speed = 0;
      boss.fireCooldown = 0;
      boss.damage = 60;

      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
        if (player.stats.deaths > 0) break;
      }

      expect(player.stats.deaths).toBe(1);
      expect(state.enemies.find((e) => e.id === boss.id)).toBeUndefined();
      expect(ev.phase).toBe('uninvestigated');
      expect(ev.raiderShipId).toBeUndefined();

      // Returning near event coordinates respawns the named raider boss
      player.x = ev.x + 250;
      player.y = ev.y;
      engine.step(0.05);
      expect(ev.phase).toBe('active');
      expect(ev.raiderShipId).toBeDefined();
    });
  });

  describe('Off-Screen Enemy Tracking (Seen-On-Screen + 750 Range)', () => {
    it('only tracks hostile ships after they enter the screen and drops tracking beyond 750', async () => {
      const { computeTrackedOffscreenEnemies, ENEMY_TRACK_MAX_DIST } = await import(
        '../src/ui/HudView'
      );
      expect(ENEMY_TRACK_MAX_DIST).toBe(750);

      const state = createInitialGameState(makeFaction(), 2014);
      const player = state.players[state.localPlayerId];
      player.x = 0;
      player.y = 0;

      const tracked = new Set<string>();
      const raider = createEnemyShip({
        id: 'offscreen_raider',
        name: 'Dusk Raider',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        x: 500,
        y: 0,
        angle: Math.PI,
        hp: 100,
        maxShield: 0,
        speed: 140,
        damage: 10,
        range: 300,
        fireRate: 1,
        tier: 1,
        homeX: 500,
        homeY: 0,
      });

      expect(computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked)).toHaveLength(0);
      raider.x = 200;
      expect(computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked)).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(true);
      raider.x = 620;
      expect(computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked)).toHaveLength(1);
      // Once enemy loses interest (returning), off-screen tracker disappears immediately
      raider.aiState = 'returning';
      expect(computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked)).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(false);
      // Re-acquire and verify max distance drop still works
      raider.aiState = 'chasing';
      raider.x = 200;
      computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked);
      raider.x = 760;
      expect(computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked)).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(false);
    });

    it('emits no lost-interest toast on disengage and emits near-ship lootPopup with quantity & quality on loot pickup', () => {
      const state = createInitialGameState(makeFaction(), 2028);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const chaser = createEnemyShip({
        id: 'silent_disengage_enemy',
        name: 'Dusk Skiff',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: true,
        aiState: 'chasing',
        visionRadius: 300,
        x: 2000,
        y: 0,
        angle: 0,
        hp: 100,
        maxShield: 0,
        speed: 0,
        damage: 0,
        range: 200,
        fireRate: 1,
        fireCooldown: 99,
        tier: 1,
        homeX: 2000,
        homeY: 0,
      });
      state.enemies = [chaser];
      player.x = chaser.x + 520;
      player.y = chaser.y;

      let sawLostInterestToast = false;
      for (let i = 0; i < 60; i++) {
        const events = engine.step(0.05);
        if (events.some((ev) => ev.text.toLowerCase().includes('lost sight'))) {
          sawLostInterestToast = true;
        }
      }
      expect(chaser.aiState).toBe('returning');
      expect(sawLostInterestToast).toBe(false);

      // Spawn a high-quality aether loot drop directly on the player and collect it
      state.lootDrops.push({
        id: 'loot_popup_test_1',
        x: player.x,
        y: player.y,
        vx: 0,
        vy: 0,
        resource: {
          id: 'aether',
          quality: 'high',
          amount: 3,
        },
        ttl: 30,
      });
      const pickupEvents = engine.step(0.05);
      const lootEv = pickupEvents.find((ev) => ev.lootPopup !== undefined);
      expect(lootEv).toBeDefined();
      expect(lootEv?.suppressToast).toBe(true);
      expect(lootEv?.text).toBe('');
      expect(lootEv?.lootPopup).toEqual({
        kind: 'resource',
        resourceId: 'aether',
        quality: 'high',
        amount: 3,
      });
    });

    it('auto-clears map waypoints upon arrival and tracks approaching discovered planets (<=750 named, 750-1250 tag-only, >1250 hidden, skipping undiscovered or on-screen)', async () => {
      const {
        PLANET_APPROACH_MAX_DIST,
        PLANET_APPROACH_NAME_DIST,
        computeApproachingDiscoveredPlanets,
        shouldClearTrackedWaypoint,
      } = await import('../src/ui/HudView');
      expect(PLANET_APPROACH_NAME_DIST).toBe(750);
      expect(PLANET_APPROACH_MAX_DIST).toBe(1250);

      const state = createInitialGameState(makeFaction(), 2030);
      const player = state.players[state.localPlayerId];
      player.x = 0;
      player.y = 0;
      player.vx = 180;
      player.vy = 0;
      player.angle = 0;

      const target = state.planets[0];
      target.x = 500;
      target.y = 0;
      target.discovered = true;
      target.owner = 'player';
      target.focus = 'refining';

      // Far away -> waypoint stays active
      expect(shouldClearTrackedWaypoint(player, target)).toBe(false);
      // Reaching planet orbit -> waypoint auto-clears
      expect(shouldClearTrackedWaypoint({ x: target.x - target.orbitRadius, y: 0 }, target)).toBe(
        true,
      );

      // Set up 4 planets:
      // - target: discovered ahead at 500 (<=750 -> showName: true)
      // - mid: discovered behind at -950 (750..1250 -> showName: false, tag only)
      // - hidden: undiscovered ahead at 450 (must not appear)
      // - far: discovered ahead at 1300 (>1250 -> must not appear)
      const mid = state.planets[1];
      mid.x = -950;
      mid.y = 0;
      mid.discovered = true;

      const hidden = state.planets[2];
      hidden.x = 450;
      hidden.y = 0;
      hidden.discovered = false;

      const far = state.planets[3];
      far.x = 1300;
      far.y = 0;
      far.discovered = true;

      // Move all other planets far away so test is isolated
      for (let i = 4; i < state.planets.length; i++) {
        state.planets[i].x = 9000;
        state.planets[i].y = 9000;
      }

      const approaching = computeApproachingDiscoveredPlanets(
        state.planets,
        player,
        428,
        760,
        new Set(),
      );
      expect(approaching.some((p) => p.planet.id === hidden.id)).toBe(false);
      expect(approaching.some((p) => p.planet.id === far.id)).toBe(false);
      expect(approaching[0]?.planet.id).toBe(target.id);
      expect(approaching[0]?.isHeadingToward).toBe(true);
      expect(approaching[0]?.showName).toBe(true);
      expect(approaching[1]?.planet.id).toBe(mid.id);
      expect(approaching[1]?.isHeadingToward).toBe(false);
      expect(approaching[1]?.showName).toBe(false);

      // Once planet is on-screen (x = 120), edge indicator disappears
      target.x = 120;
      const afterOnScreen = computeApproachingDiscoveredPlanets(
        state.planets,
        player,
        428,
        760,
        new Set(),
      );
      expect(afterOnScreen.some((p) => p.planet.id === target.id)).toBe(false);
    });
  });

  describe('Early-Game Balance, Ring 3–4 Escalation & Predictive Lead Aim vs Circling Enemies', () => {
    it('keeps Ring 1 gentle, escalates enemy density and difficulty in Rings 3–4, and keeps scout/pack cargo small', () => {
      const state = createInitialGameState(makeFaction(), 2026);
      const ring1Radius = state.worldRadius * 0.25;
      const ring2Radius = state.worldRadius * 0.5;
      const hostiles = state.enemies.filter((e) => e.disposition === 'hostile');
      const ring1Hostiles = hostiles.filter((e) => Math.hypot(e.x, e.y) <= ring1Radius + 120);
      const outerHostiles = hostiles.filter((e) => Math.hypot(e.x, e.y) > ring2Radius);

      expect(ring1Hostiles.length).toBeLessThanOrEqual(2);
      // Outer rings (3 & 4) carry denser and deadlier hostile fleets
      expect(outerHostiles.length).toBeGreaterThan(ring1Hostiles.length * 3);

      // Verify Ring 4 scout is significantly tougher & hits harder than Ring 1 scout
      const rng = new SeededRng(444);
      let seq = 1;
      const r1Scout = createScoutShip(rng, (p) => `${p}_${seq++}`, 1, 600, 0);
      const r4Scout = createScoutShip(rng, (p) => `${p}_${seq++}`, 4, 3400, 0);
      expect(r4Scout.maxHp).toBeGreaterThan(r1Scout.maxHp * 1.5);
      expect(r4Scout.damage).toBeGreaterThan(r1Scout.damage * 1.5);

      for (let i = 0; i < 15; i++) {
        const scout = createScoutShip(rng, (p) => `${p}_${seq++}`, 2, 1200, 0);
        const totalUnits = scout.stolenCargo.reduce((s, c) => s + c.amount, 0);
        expect(totalUnits).toBeLessThanOrEqual(1);
      }
      const pack = createPackSquad(rng, (p) => `${p}_${seq++}`, 2, 1400, 0, { x: 1800, y: 0 }, 2);
      const packCargo = pack.reduce(
        (sum, ship) => sum + ship.stolenCargo.reduce((s, c) => s + c.amount, 0),
        0,
      );
      expect(packCargo).toBeLessThanOrEqual(1);
    });

    it('reliably hits and destroys a continuously circling fast enemy using predictive lead aiming and swept collision', () => {
      const state = createInitialGameState(makeFaction(), 2027);
      state.unlockedTechs.push('ring_2_drive', 'ring_3_drive', 'ring_4_drive');
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;

      player.x = 2000;
      player.y = 0;
      player.vx = 0;
      player.vy = 0;
      player.hp = 500;
      player.shield = 100;

      // Fast scout that orbits continuously around the player at ~220u
      const circler = createEnemyShip({
        id: 'circling_scout',
        name: 'Circling Dart',
        kind: 'bandit',
        enemyClass: 'scout',
        faction: 'bandit',
        disposition: 'hostile',
        provoked: true,
        aiState: 'chasing',
        x: player.x + 220,
        y: player.y,
        angle: Math.PI / 2,
        hp: 65,
        maxShield: 10,
        speed: 205,
        damage: 0,
        range: 260,
        fireRate: 0.5,
        fireCooldown: 999,
        tier: 2,
        homeX: player.x,
        homeY: player.y,
      });
      state.enemies = [circler];

      for (let i = 0; i < 160; i++) {
        circler.fireCooldown = 999;
        engine.step(0.05);
        if (!state.enemies.some((e) => e.id === 'circling_scout')) break;
      }

      // With predictive lead aiming + swept collision, the circling scout must be hit and destroyed
      expect(state.enemies.find((e) => e.id === 'circling_scout')).toBeUndefined();
    });
  });
});
