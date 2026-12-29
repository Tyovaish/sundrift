import { describe, expect, it } from 'vitest';
import { createPlayerFaction } from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import { getLocationById } from '../src/sim/economy';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import {
  createWorldEvent,
  DEBRIS_SALVAGE_RADIUS,
  ESCORT_INTERACT_RADIUS,
  EVENT_INVESTIGATE_RADIUS,
  getNearbyInteractableEvent,
} from '../src/sim/worldEvents';

function makeFaction() {
  return createPlayerFaction('Solaris Vanguard', 'sunburst');
}

describe('Dynamic Frontier Random Events', () => {
  it('spawns an initial Ring 1 mystery signal at campaign start and supports tracking and dismissal', () => {
    const state = createInitialGameState(makeFaction(), 8101);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];

    expect(state.worldEvents.length).toBeGreaterThanOrEqual(1);
    const ev = state.worldEvents[0];
    expect(ev.phase).toBe('uninvestigated');
    expect(ev.ring).toBe(1);

    // Track event
    engine.dispatch({ type: 'track_event', playerId: player.id, eventId: ev.id });
    expect(ev.tracked).toBe(true);

    // Clear tracking
    engine.dispatch({ type: 'track_event', playerId: player.id, eventId: null });
    expect(ev.tracked).toBe(false);

    // Dismiss marks event as no longer live (failed)
    engine.dispatch({ type: 'dismiss_event', playerId: player.id, eventId: ev.id });
    expect(ev.phase).toBe('failed');
  });

  it('reveals a Named Raider signal within 420u and awards instant in-space payout upon kill', () => {
    const state = createInitialGameState(makeFaction(), 8102);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    state.enemies = [];
    state.mines = [];
    state.worldEvents = [];
    state.eventSpawnCooldown = 9999;

    const rng = new SeededRng(8102);
    const ev = createWorldEvent(state, rng, () => 'ev-raider-1', {
      kind: 'named_raider',
      ring: 2,
    });
    state.worldEvents.push(ev);

    // Far away -> remains uninvestigated
    player.x = ev.x + EVENT_INVESTIGATE_RADIUS + 200;
    player.y = ev.y;
    engine.step(0.05);
    expect(ev.phase).toBe('uninvestigated');

    // Fly within 420u -> investigates & spawns named raider boss
    player.x = ev.x + 200;
    player.y = ev.y;
    engine.step(0.05);
    expect(ev.phase).toBe('active');
    expect(ev.raiderShipId).toBeDefined();

    const boss = state.enemies.find((e) => e.id === ev.raiderShipId)!;
    expect(boss).toBeDefined();
    expect(boss.kind).toBe('bounty');
    expect(boss.eventId).toBe(ev.id);

    const creditsBefore = player.credits;
    const relicsBefore = player.cargo.relics;
    const bountiesBefore = player.stats.bountiesClaimed;

    // Kill the boss via player weapons
    boss.x = player.x + 70;
    boss.y = player.y;
    boss.shield = 0;
    boss.hp = 10;
    boss.fireCooldown = 99;

    for (let i = 0; i < 40; i++) {
      engine.step(0.05);
      if (ev.phase === 'completed') break;
    }

    expect(ev.phase).toBe('completed');
    expect(player.stats.bountiesClaimed).toBe(bountiesBefore + 1);
    expect(player.credits).toBeGreaterThanOrEqual(creditsBefore + ev.rewardCredits);
    expect(player.cargo.relics).toBeGreaterThanOrEqual(relicsBefore + ev.rewardRelics);
  });

  it('channels a 3.5s salvage beam inside a Debris Field, triggers Scavenger trap in Ring 2+, and drops loot on completion', () => {
    const state = createInitialGameState(makeFaction(), 8103);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    state.enemies = [];
    state.mines = [];
    state.lootDrops = [];
    state.worldEvents = [];
    state.eventSpawnCooldown = 9999;

    const rng = new SeededRng(8103);
    const ev = createWorldEvent(state, rng, () => 'ev-debris-1', {
      kind: 'debris_field',
      ring: 2,
    });
    ev.hasTrap = true; // Deterministically verify Scavenger trap
    state.worldEvents.push(ev);

    // Reveal at <= 420u
    player.x = ev.x + 300;
    player.y = ev.y;
    engine.step(0.05);
    expect(ev.phase).toBe('active');
    expect(ev.salvageProgress).toBe(0);

    // Move inside 140u salvage circle
    player.x = ev.x + DEBRIS_SALVAGE_RADIUS * 0.5;
    player.y = ev.y;
    const nearby = getNearbyInteractableEvent(state, player);
    expect(nearby).not.toBeNull();
    expect(nearby!.inInteractRange).toBe(true);

    const creditsBefore = player.credits;
    // Step halfway (~1.8s) -> trap should trigger at 40%
    for (let i = 0; i < 36; i++) {
      player.x = ev.x + 60;
      player.y = ev.y;
      player.hp = 999;
      engine.step(0.05);
    }
    expect(ev.trapTriggered).toBe(true);
    expect(state.enemies.some((e) => e.eventId === ev.id && e.disposition === 'hostile')).toBe(true);

    // Continue orbiting to 100% completion
    for (let i = 0; i < 50; i++) {
      player.x = ev.x + 60;
      player.y = ev.y;
      player.hp = 999;
      engine.step(0.05);
      if (ev.phase === 'completed') break;
    }

    expect(ev.phase).toBe('completed');
    expect(player.credits).toBeGreaterThanOrEqual(creditsBefore + ev.rewardCredits);
    expect(state.lootDrops.length).toBeGreaterThan(0);
  });

  it('spawns a stranded NPC ship with an interaction circle, starts escort via start_escort, spawns ambush waves, and pays on arrival', () => {
    const state = createInitialGameState(makeFaction(), 8104);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    state.enemies = [];
    state.mines = [];
    state.worldEvents = [];
    state.eventSpawnCooldown = 9999;

    const rng = new SeededRng(8104);
    const ev = createWorldEvent(state, rng, () => 'ev-escort-1', {
      kind: 'escort_convoy',
      ring: 1,
    });
    state.worldEvents.push(ev);

    // Investigate within 420u -> spawns friendly escort_npc holding position
    player.x = ev.x + 250;
    player.y = ev.y;
    engine.step(0.05);
    expect(ev.phase).toBe('active');
    expect(ev.escortStarted).toBe(false);
    expect(ev.escortShipId).toBeDefined();

    const escortShip = state.enemies.find((e) => e.id === ev.escortShipId)!;
    expect(escortShip).toBeDefined();
    expect(escortShip.kind).toBe('escort_npc');
    expect(escortShip.disposition).toBe('friendly');

    // Too far from interaction circle -> start_escort rejected
    player.x = escortShip.x + ESCORT_INTERACT_RADIUS + 120;
    player.y = escortShip.y;
    engine.dispatch({ type: 'start_escort', playerId: player.id, eventId: ev.id });
    expect(ev.escortStarted).toBe(false);

    // Fly inside 165u interaction circle -> nearby interactable & start_escort succeeds
    player.x = escortShip.x + 60;
    player.y = escortShip.y;
    const nearby = getNearbyInteractableEvent(state, player);
    expect(nearby).not.toBeNull();
    expect(nearby!.event.id).toBe(ev.id);
    expect(nearby!.inInteractRange).toBe(true);

    engine.dispatch({ type: 'start_escort', playerId: player.id, eventId: ev.id });
    expect(ev.escortStarted).toBe(true);

    const dest = getLocationById(state, ev.destLocationId!)!;
    expect(dest).toBeDefined();

    const creditsBefore = player.credits;
    const relicsBefore = player.cargo.relics;
    let sawAmbushWave = false;

    // Advance convoy to destination while keeping player alongside and protecting escort HP
    for (let i = 0; i < 600; i++) {
      player.x = escortShip.x + 40;
      player.y = escortShip.y;
      escortShip.hp = escortShip.maxHp;
      engine.step(0.1);
      if ((ev.escortWavesSpawned ?? 0) > 0) {
        sawAmbushWave = true;
      }
      if (ev.phase === 'completed') break;
    }

    expect(sawAmbushWave).toBe(true);
    expect(ev.phase).toBe('completed');
    expect(player.credits).toBeGreaterThanOrEqual(creditsBefore + ev.rewardCredits);
    expect(player.cargo.relics).toBeGreaterThanOrEqual(relicsBefore + ev.rewardRelics);
    expect(state.enemies.find((e) => e.id === escortShip.id)).toBeUndefined();
  });

  it('fails an escort event cleanly if the escorted NPC ship is destroyed by raiders', () => {
    const state = createInitialGameState(makeFaction(), 8105);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    state.enemies = [];
    state.mines = [];
    state.worldEvents = [];
    state.eventSpawnCooldown = 9999;

    const rng = new SeededRng(8105);
    const ev = createWorldEvent(state, rng, () => 'ev-escort-fail', {
      kind: 'escort_convoy',
      ring: 1,
    });
    state.worldEvents.push(ev);

    player.x = ev.x + 50;
    player.y = ev.y;
    engine.step(0.05);
    engine.dispatch({ type: 'start_escort', playerId: player.id, eventId: ev.id });
    expect(ev.escortStarted).toBe(true);

    const escortShip = state.enemies.find((e) => e.id === ev.escortShipId)!;
    escortShip.hp = 5;
    escortShip.shield = 0;

    // Fire a hostile projectile directly at the escort ship
    state.projectiles.push({
      id: 'proj-ambush-kill',
      ownerId: 'bandit-test',
      fromPlayer: false,
      faction: 'bandit',
      archetype: 'pulse',
      x: escortShip.x - 10,
      y: escortShip.y,
      vx: 400,
      vy: 0,
      damage: 40,
      ttl: 1,
    });

    engine.step(0.05);
    expect(ev.phase).toBe('failed');
  });

  it('expires uninvestigated signals after their countdown elapses', () => {
    const state = createInitialGameState(makeFaction(), 8106);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    state.worldEvents = [];
    state.eventSpawnCooldown = 9999;

    const rng = new SeededRng(8106);
    const ev = createWorldEvent(state, rng, () => 'ev-expire', {
      kind: 'debris_field',
      ring: 1,
    });
    ev.expiresIn = 0.18;
    state.worldEvents.push(ev);

    // Keep player far away
    player.x = ev.x + 2000;
    player.y = ev.y;

    for (let i = 0; i < 6; i++) {
      engine.step(0.05);
    }

    expect(ev.phase === 'failed' || !state.worldEvents.some((e) => e.id === ev.id)).toBe(true);
  });
});
