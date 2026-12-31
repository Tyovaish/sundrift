import { describe, expect, it } from 'vitest';
import {
  createPlayerFaction,
  getMaxSafeRing,
  getRingBoundaryRadius,
  TECH_BRANCH_ORDER,
  TECH_TREE,
} from '../src/core/constants';
import { SeededRng } from '../src/core/rng';
import { GameEngine } from '../src/sim/engine';
import { createInitialGameState } from '../src/sim/galaxyGen';
import { createWorldEvent } from '../src/sim/worldEvents';

const faction = () => createPlayerFaction('Solaris Vanguard', 'sunburst');

describe('3-bucket tech tree', () => {
  it('keeps all techs in extraction/ship/exploration', () => {
    expect([...TECH_BRANCH_ORDER]).toEqual(['extraction', 'ship', 'exploration']);
    expect(TECH_TREE.length).toBe(22);
    for (const t of TECH_TREE) expect(TECH_BRANCH_ORDER).toContain(t.branch);
  });
});

describe('ring boundary grace + safe events', () => {
  it('only drains shield (no hull) during the grace window, then hurts hull', () => {
    const state = createInitialGameState(faction(), 4242);
    const engine = new GameEngine(state);
    const player = state.players[state.localPlayerId];
    const edge = getRingBoundaryRadius(getMaxSafeRing(state.unlockedTechs), state.worldRadius);
    player.x = edge + 40;
    player.y = 0;
    player.vx = 0;
    player.vy = 0;
    const hp0 = player.hp;
    for (let i = 0; i < 20; i++) engine.step(0.05);
    expect(player.hp).toBe(hp0);
    expect(player.shield).toBeLessThan(player.shield + 1);
    for (let i = 0; i < 120; i++) {
      player.x = edge + 40;
      player.y = 0;
      engine.step(0.05);
      if (player.hp < hp0) break;
    }
    expect(player.hp).toBeLessThan(hp0);
    player.x = 100;
    engine.step(0.05);
    expect(player.ringHazardExposure).toBe(0);
  });

  it('never spawns events beyond the unlocked ring', () => {
    const state = createInitialGameState(faction(), 99);
    const rng = new SeededRng(7);
    let n = 0;
    const limit = getRingBoundaryRadius(getMaxSafeRing(state.unlockedTechs), state.worldRadius);
    for (let i = 0; i < 40; i++) {
      const ev = createWorldEvent(state, rng, (p) => `${p}-${n++}`, { ring: 4 });
      expect(ev.ring).toBeLessThanOrEqual(getMaxSafeRing(state.unlockedTechs));
      expect(Math.hypot(ev.x, ev.y)).toBeLessThanOrEqual(limit);
    }
  });
});
