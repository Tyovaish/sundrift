import { describe, expect, it } from 'vitest';
import {
  PLANET_DEFENSE_LEVELS,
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

describe('SUNDRIFT Enemy Mechanics Overhaul', () => {
  describe('Reduced Cargo-Pickup Mercenary Spawns', () => {
    it('builds heat slowly (<= 0.05/unit), decays heat when not extracting even with cargo, and caps active mercenaries at <= 2', () => {
      const state = createInitialGameState('meridian', 2001);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.patrolSpawnCooldown = 9999;

      const homeworld = state.planets[0];
      homeworld.stockpile.silica = 20;

      // Orbit owned colony to trigger drive-by cargo pickup
      player.x = homeworld.x + homeworld.orbitRadius * 0.6;
      player.y = homeworld.y;

      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
      }

      const unitsPickedUp = getCargoUsed(player.cargo);
      expect(unitsPickedUp).toBeGreaterThan(0);
      expect(player.mercenaryHeat / unitsPickedUp).toBeLessThanOrEqual(0.05);

      // Move out to open space while still holding cargo; heat must decay
      player.x = homeworld.x + 700;
      player.y = homeworld.y;
      player.cargo.alloys = 12;
      player.mercenaryHeat = 0.6;

      // Step 3.0s (elapsed stays below first 8.0s roll so we isolate pure decay)
      for (let i = 0; i < 60; i++) {
        engine.step(0.05);
      }

      expect(player.extractingPlanetId).toBeNull();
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
            stolenCargo: {},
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
      const state = createInitialGameState('solstice', 2002);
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

      // Outside vision circle -> stays on patrol
      player.x = patroller.x + visionR + 60;
      player.y = patroller.y;
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(patroller.aiState).toBe('patrol');
      expect(patroller.provoked).toBe(false);

      // Enter vision circle -> enters chasing
      player.x = patroller.x + visionR - 40;
      player.y = patroller.y;
      engine.step(0.05);
      expect(patroller.aiState).toBe('chasing');

      // Mark provoked and move outside disengageR (max(310*1.45, 300*1.35) = 449.5) but below 1.45 * disengageR
      patroller.provoked = true;
      player.x = patroller.x + 490;
      player.y = patroller.y;

      // After 1.0s (< 2.2s) -> still chasing
      for (let i = 0; i < 20; i++) {
        engine.step(0.05);
      }
      expect(patroller.aiState).toBe('chasing');
      expect(patroller.loseInterestTimer).toBeGreaterThan(0);

      // After another 1.4s (total 2.4s > 2.2s) -> transitions to returning and clears provoked
      for (let i = 0; i < 28; i++) {
        engine.step(0.05);
      }
      expect(patroller.aiState).toBe('returning');
      expect(patroller.provoked).toBe(false);
    });
  });

  describe('Stealth Equipment Shrinks Enemy Circles', () => {
    it('lowers stats.stealthFactor and getEffectiveVisionRadius so stealthed players avoid aggro at distances that alert on unstealthed players', () => {
      const state = createInitialGameState('solstice', 2003);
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

      const unstealthedStats = computeShipStats(player, state.unlockedTechs);
      const unstealthedVision = getEffectiveVisionRadius(raider, player, state.unlockedTechs);
      expect(unstealthedStats.stealthFactor).toBe(1);
      expect(unstealthedVision).toBe(310);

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
      expect(stealthedVision).toBeLessThan(unstealthedVision);

      // Distance 240 is outside stealthed vision (186) but inside unstealthed vision (310)
      player.x = raider.x + 240;
      player.y = raider.y;
      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
      }
      expect(raider.aiState).toBe('patrol');

      // Remove stealth parts -> enemy immediately detects player at the same distance
      engine.dispatch({ type: 'unequip_part', playerId: player.id, slot: 'utility', slotIndex: 0 });
      engine.dispatch({ type: 'unequip_part', playerId: player.id, slot: 'hull', slotIndex: 0 });
      engine.step(0.05);
      expect(raider.aiState).toBe('chasing');
    });
  });

  describe('Contraband Detection by Friendly Ships', () => {
    it('keeps friendly scanner peaceful at 0 contraband, turns hostile with contrabandAggro when carrying contraband, and reverts to friendly on escape', () => {
      const state = createInitialGameState('solstice', 2004);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const scannerShip = createEnemyShip({
        id: 'friendly_scanner_1',
        name: 'Solstice Cruiser',
        kind: 'patrol',
        faction: 'solstice',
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

      // Inside vision circle with 0 contraband -> stays friendly
      player.x = scannerShip.x + 200;
      player.y = scannerShip.y;
      player.cargo.contraband = 0;
      for (let i = 0; i < 15; i++) {
        engine.step(0.05);
      }
      expect(scannerShip.disposition).toBe('friendly');
      expect(scannerShip.contrabandAggro).toBe(false);

      // Carry contraband inside circle -> turns hostile with contrabandAggro
      player.cargo.contraband = 3;
      engine.step(0.05);
      expect(scannerShip.disposition).toBe('hostile');
      expect(scannerShip.contrabandAggro).toBe(true);
      expect(scannerShip.aiState).toBe('chasing');

      // Escape outside disengage range -> loses interest and reverts to friendly
      player.x = scannerShip.x + 480;
      player.y = scannerShip.y;
      for (let i = 0; i < 50; i++) {
        engine.step(0.05);
      }
      expect(scannerShip.aiState).toBe('returning');
      expect(scannerShip.disposition).toBe('friendly');
      expect(scannerShip.contrabandAggro).toBe(false);
      expect(scannerShip.provoked).toBe(false);
    });
  });

  describe('Planetary Defense Investment & Anti-Enemy Turrets', () => {
    it('colonizes at defenseLevel 0 (no turrets), upgrades Lv 1-3 deducting credits/alloys, destroys nearby hostiles, and deploys 4 friendly mines at Lv 3', () => {
      const state = createInitialGameState('solstice', 2005);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const targetPlanet = state.planets.find((p) => p.owner === 'neutral' && p.ring === 2)!;
      targetPlanet.probed = true;
      targetPlanet.discovered = true;
      player.credits = 5000;
      player.cargo.alloys = 40;
      player.x = targetPlanet.x + targetPlanet.orbitRadius + 300;
      player.y = targetPlanet.y;

      engine.dispatch({
        type: 'colonize_planet',
        playerId: player.id,
        planetId: targetPlanet.id,
        focus: 'extraction',
      });
      expect(targetPlanet.owner).toBe('solstice');
      expect(targetPlanet.defenseLevel).toBe(0);

      // Hostile enemy inside orbit does NOT get shot at defenseLevel 0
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

      for (let i = 0; i < 30; i++) {
        engine.step(0.05);
      }
      expect(state.projectiles.some((p) => p.fromFriendlyPlanet)).toBe(false);
      expect(raider.hp).toBe(30);

      // Upgrade to Lv 1 and verify cost deduction & turret kill
      const lv1Cost = getPlanetDefenseUpgradeCost(targetPlanet);
      const creditsBeforeLv1 = player.credits;
      const alloysBeforeLv1 = player.cargo.alloys;
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });

      expect(targetPlanet.defenseLevel).toBe(1);
      expect(player.credits).toBe(creditsBeforeLv1 - lv1Cost.credits);
      expect(player.cargo.alloys).toBe(alloysBeforeLv1 - lv1Cost.alloys);

      let sawFriendlyBolt = false;
      for (let i = 0; i < 80; i++) {
        engine.step(0.05);
        if (state.projectiles.some((p) => p.fromFriendlyPlanet)) {
          sawFriendlyBolt = true;
        }
        if (raider.hp <= 0) break;
      }
      expect(sawFriendlyBolt).toBe(true);
      expect(state.enemies.find((e) => e.id === 'colony_raider')).toBeUndefined();

      // Upgrade to Lv 2 and Lv 3 -> verifies costs and 4 friendly mines deployed at Lv 3
      const lv2Cost = getPlanetDefenseUpgradeCost(targetPlanet);
      expect(lv2Cost.nextLevel).toBe(2);
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });
      expect(targetPlanet.defenseLevel).toBe(2);
      expect(
        state.mines.filter((m) => m.planetId === targetPlanet.id && m.owner === player.faction),
      ).toHaveLength(0);

      const lv3Cost = getPlanetDefenseUpgradeCost(targetPlanet);
      expect(lv3Cost.nextLevel).toBe(3);
      expect(PLANET_DEFENSE_LEVELS[3].deploysFriendlyMines).toBe(true);
      const creditsBeforeLv3 = player.credits;
      const alloysBeforeLv3 = player.cargo.alloys;
      engine.dispatch({
        type: 'upgrade_planet_defense',
        playerId: player.id,
        planetId: targetPlanet.id,
      });

      expect(targetPlanet.defenseLevel).toBe(3);
      expect(player.credits).toBe(creditsBeforeLv3 - lv3Cost.credits);
      expect(player.cargo.alloys).toBe(alloysBeforeLv3 - lv3Cost.alloys);
      expect(
        state.mines.filter((m) => m.planetId === targetPlanet.id && m.owner === player.faction),
      ).toHaveLength(4);
    });
  });

  describe('Enemy Classes (Scout, Pack, Dreadnought with Breakable Parts)', () => {
    it('creates fast low-HP scout ships via createScoutShip', () => {
      const rng = new SeededRng(2006);
      let seq = 1;
      const nextId = (p: string): string => `${p}_${seq++}`;
      const scout = createScoutShip(rng, nextId, 1, 1000, 1000);

      expect(scout.enemyClass).toBe('scout');
      expect(scout.speed).toBeGreaterThanOrEqual(200);
      expect(scout.maxHp).toBeLessThanOrEqual(70);
    });

    it('creates 3 pack ships sharing a squadId and alerts the entire squad when one spots the player', () => {
      const state = createInitialGameState('solstice', 2007);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const rng = new SeededRng(2007);
      let seq = 1;
      const nextId = (p: string): string => `${p}_${seq++}`;
      const squad = createPackSquad(rng, nextId, 2, 2000, 0, { x: 2500, y: 0 }, 3);

      expect(squad).toHaveLength(3);
      const squadId = squad[0].squadId;
      expect(squadId).toBeTruthy();
      for (const ship of squad) {
        expect(ship.enemyClass).toBe('pack');
        expect(ship.squadId).toBe(squadId);
        expect(ship.aiState).toBe('patrol');
        ship.speed = 0;
      }

      // Position squad[0] close enough to detect player, while squad[1] & squad[2] are outside visionR
      const visionR = getEffectiveVisionRadius(squad[0], player, state.unlockedTechs);
      squad[0].x = 2000;
      squad[0].y = 0;
      squad[1].x = 2120;
      squad[1].y = 0;
      squad[2].x = 2150;
      squad[2].y = 40;
      player.x = squad[0].x - (visionR - 30);
      player.y = 0;

      expect(Math.hypot(player.x - squad[1].x, player.y - squad[1].y)).toBeGreaterThan(visionR);
      expect(Math.hypot(player.x - squad[2].x, player.y - squad[2].y)).toBeGreaterThan(visionR);

      state.enemies = squad;
      engine.step(0.05);

      expect(squad[0].aiState).toBe('chasing');
      expect(squad[1].aiState).toBe('chasing');
      expect(squad[2].aiState).toBe('chasing');
    });

    it('breaks Dreadnought parts across HP thresholds, drops salvage, reduces damage/speed, and disables missiles & AoE shield', () => {
      const state = createInitialGameState('solstice', 2008);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.patrolSpawnCooldown = 9999;
      state.lootDrops = [];

      const rng = new SeededRng(2008);
      let seq = 1;
      const nextId = (p: string): string => `${p}_${seq++}`;
      const dread = createDreadnoughtShip(rng, nextId, 3, 2200, 0);

      expect(dread.enemyClass).toBe('dreadnought');
      expect(dread.weaponArchetype).toBe('missile');
      expect(dread.aoeShieldRadius).toBeGreaterThan(0);
      expect(dread.breakableParts).toHaveLength(4);

      const initialDamage = dread.damage;
      const initialSpeed = dread.speed;

      // Freeze dreadnought movement/attacks and keep player safely outside AoE radius
      dread.speed = 0;
      dread.damage = initialDamage;
      dread.fireCooldown = 999;
      state.enemies = [dread];

      // Give player a controlled 25-dmg fast pulse weapon so every threshold breaks cleanly before death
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

      for (let i = 0; i < 120; i++) {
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
      expect(dread.aoeShieldDps).toBe(0);
      expect(dread.speed).toBeLessThan(initialSpeed);
    });
  });

  describe('Enemy Homing Missiles', () => {
    it('actively turns enemy missile velocity vector toward a moving player', () => {
      const state = createInitialGameState('solstice', 2009);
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

      // Player sits due East and accelerates rapidly North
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

      // Step further while player moves North -> missile should curve upward (+y)
      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
      }

      const tracked = state.projectiles.find((p) => p.id === missileId);
      expect(tracked).toBeDefined();
      const updatedAngle = Math.atan2(tracked!.vy, tracked!.vx);
      expect(tracked!.vy).toBeGreaterThan(30);
      expect(updatedAngle).toBeGreaterThan(initialAngle + 0.1);
    });
  });

  describe('Enemy AoE Damage Shield', () => {
    it('damages player inside aoeShieldRadius while enemy.shield > 0 and stops dealing AoE damage when enemy.shield === 0', () => {
      const state = createInitialGameState('solstice', 2010);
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

      // 1.0s inside AoE while enemy shield > 0 -> ~20 damage dealt
      for (let i = 0; i < 20; i++) {
        aoeShip.fireCooldown = 999;
        engine.step(0.05);
      }
      const afterActivePool = player.shield + player.hp;
      expect(afterActivePool).toBeLessThan(startPool - 10);

      // Deplete enemy shield and prevent recharge -> 0 AoE damage over next 1.0s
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
  });

  describe('Planetary Proximity Mines', () => {
    it('arms hostile mines when player enters triggerRadius, counts down fuseTimer, damages player on detonation, and allows early destruction by player projectiles', () => {
      const state = createInitialGameState('solstice', 2011);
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
      expect(mine.orbitRadius).toBeGreaterThan(neutralPlanet.orbitRadius);
      expect(mine.orbitRadius).toBeLessThanOrEqual(neutralPlanet.orbitRadius + 50);
      mine.orbitSpeed = 0;

      // Outside triggerRadius -> remains unarmed
      player.x = mine.x + mine.triggerRadius + 80;
      player.y = mine.y;
      engine.step(0.05);
      expect(mine.armed).toBe(false);

      // Enter triggerRadius -> arms and counts down fuseTimer
      player.x = mine.x + 30;
      player.y = mine.y;
      engine.step(0.05);
      expect(mine.armed).toBe(true);
      const fuseAfterArm = mine.fuseTimer;

      engine.step(0.05);
      expect(mine.fuseTimer).toBeLessThan(fuseAfterArm);

      // Step through remaining fuse while staying inside blastRadius -> explodes and damages player
      const poolBefore = player.shield + player.hp;
      for (let i = 0; i < 65; i++) {
        engine.step(0.05);
        if (state.mines.length === 0) break;
      }
      expect(state.mines).toHaveLength(0);
      expect(player.shield + player.hp).toBeLessThan(poolBefore);

      // Early destruction by player projectile from outside blastRadius
      const [mine2] = spawnPlanetMines(state, neutralPlanet, 'bandit', 1, rng, nextId);
      mine2.orbitSpeed = 0;
      player.x = mine2.x - 240;
      player.y = mine2.y;
      const poolBeforeShoot = player.shield + player.hp;

      state.projectiles.push({
        id: 'proj_mine_buster',
        ownerId: player.id,
        fromPlayer: true,
        faction: player.faction,
        archetype: 'rail',
        x: mine2.x - 20,
        y: mine2.y,
        vx: 400,
        vy: 0,
        damage: mine2.maxHp + 10,
        ttl: 1,
      });

      engine.step(0.05);
      expect(state.mines).toHaveLength(0);
      expect(player.shield + player.hp).toBe(poolBeforeShoot);
    });

    it('ignores player on friendly Level 3 colony mines, arms on hostile enemies, and damages hostiles on detonation', () => {
      const state = createInitialGameState('solstice', 2012);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const homeworld = state.planets[0];
      homeworld.defenseLevel = 3;
      const rng = new SeededRng(2012);
      let seq = 1;
      const nextId = (p: string): string => `${p}_${seq++}`;
      const [friendlyMine] = spawnPlanetMines(state, homeworld, player.faction, 1, rng, nextId);
      friendlyMine.orbitSpeed = 0;

      // Player sitting right on friendly mine does NOT arm it
      player.x = friendlyMine.x + 15;
      player.y = friendlyMine.y;
      for (let i = 0; i < 10; i++) {
        engine.step(0.05);
      }
      expect(friendlyMine.armed).toBe(false);

      // Move player safely aside and bring hostile enemy into triggerRadius
      player.x = homeworld.x + 600;
      player.y = homeworld.y;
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

      for (let i = 0; i < 65; i++) {
        engine.step(0.05);
        if (state.mines.length === 0) break;
      }

      expect(state.mines).toHaveLength(0);
      expect(hostile.hp).toBeLessThan(150);
    });
  });

  describe('Death Despawn Preserves Bounty Quests', () => {
    it('resets bountySpawned to false when a spawned bounty boss is despawned on player death', () => {
      const state = createInitialGameState('solstice', 2013);
      const engine = new GameEngine(state);
      const player = state.players[state.localPlayerId];
      state.enemies = [];
      state.mines = [];
      state.patrolSpawnCooldown = 9999;
      player.weaponCooldowns = [999];

      const bountyQuest = state.quests.find((q) => q.kind === 'bounty')!;
      expect(bountyQuest).toBeDefined();

      engine.dispatch({
        type: 'accept_quest',
        playerId: player.id,
        questId: bountyQuest.id,
      });
      expect(bountyQuest.accepted).toBe(true);
      expect(bountyQuest.bountySpawned).toBe(false);

      const targetPlanet = state.planets.find((p) => p.id === bountyQuest.targetPlanetId)!;
      player.x = targetPlanet.x + 300;
      player.y = targetPlanet.y;

      engine.step(0.05);
      expect(bountyQuest.bountySpawned).toBe(true);

      const boss = state.enemies.find((e) => e.bountyQuestId === bountyQuest.id)!;
      expect(boss).toBeDefined();

      // Let the bounty boss kill the player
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
      expect(bountyQuest.completed).toBe(false);
      expect(bountyQuest.accepted).toBe(true);
      expect(bountyQuest.bountySpawned).toBe(false);

      // Returning near targetPlanet cleanly respawns the bounty target
      player.x = targetPlanet.x + 300;
      player.y = targetPlanet.y;
      engine.step(0.05);
      expect(bountyQuest.bountySpawned).toBe(true);
      expect(state.enemies.some((e) => e.bountyQuestId === bountyQuest.id)).toBe(true);
    });
  });

  describe('Off-Screen Enemy Tracking (Seen-On-Screen + 750 Range)', () => {
    it('only tracks hostile ships after they enter the screen and drops tracking beyond 750', async () => {
      const { computeTrackedOffscreenEnemies, ENEMY_TRACK_MAX_DIST } = await import(
        '../src/ui/HudView'
      );
      expect(ENEMY_TRACK_MAX_DIST).toBe(750);

      const state = createInitialGameState('solstice', 2014);
      const player = state.players[state.localPlayerId];
      player.x = 0;
      player.y = 0;

      // Portrait viewport 428x760 -> halfViewH = 525, halfViewW ~= 295.6
      const tracked = new Set<string>();
      const raider = createEnemyShip({
        id: 'offscreen_raider',
        name: 'Dusk Raider',
        kind: 'bandit',
        faction: 'bandit',
        disposition: 'hostile',
        x: 500, // off-screen horizontally (> 295.6) but <= 750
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

      // 1. Unseen off-screen enemy is NOT tracked
      const beforeSeen = computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked);
      expect(beforeSeen).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(false);

      // 2. Enemy comes on screen -> gets registered as tracked (no off-screen indicator while visible)
      raider.x = 200;
      const whileOnScreen = computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked);
      expect(whileOnScreen).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(true);

      // 3. Enemy leaves screen but stays within 750 -> tracked off-screen indicator appears
      raider.x = 620;
      const whileTrackedOffscreen = computeTrackedOffscreenEnemies(
        [raider],
        player,
        428,
        760,
        tracked,
      );
      expect(whileTrackedOffscreen).toHaveLength(1);
      expect(whileTrackedOffscreen[0].enemy.id).toBe(raider.id);

      // 4. Enemy moves past 750 -> tracking drops
      raider.x = 760;
      const beyondRange = computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked);
      expect(beyondRange).toHaveLength(0);
      expect(tracked.has(raider.id)).toBe(false);

      // 5. Moving back to 620 off-screen stays untracked until it comes on screen again
      raider.x = 620;
      const reApproachUnseen = computeTrackedOffscreenEnemies([raider], player, 428, 760, tracked);
      expect(reApproachUnseen).toHaveLength(0);
    });
  });
});
