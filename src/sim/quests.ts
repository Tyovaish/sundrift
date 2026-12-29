import {
  addCargo,
  getResourceCountAtLeastQuality,
  QUALITY_META,
  RAW_RESOURCES,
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
  Quest,
  Rarity,
  ResourceId,
  ResourceQuality,
} from '../core/types';
import { createEnemyShip, qualityForRing } from './enemyFactory';
import { generateShipPart } from './lootGen';

const BOUNTY_NAMES = [
  'Kael "Redshift" Vane',
  'Mirella Voss',
  'Captain Torin Hale',
  'Nyx of the Ashen Wake',
  'Warden Dax Krill',
  'Sable Marlowe',
  'Orin "Ironjaw" Kest',
  'Vespera Nine',
  'Corsair Rennick',
  'Valkyrie Kor',
];

function pickNeighborPlanet(
  state: GameState,
  origin: Planet,
  rng: SeededRng,
  preferRing?: number,
): Planet {
  const others = state.planets.filter((p) => p.id !== origin.id);
  const byRing =
    preferRing !== undefined
      ? others.filter((p) => p.ring === preferRing)
      : others.filter((p) => Math.abs(p.ring - origin.ring) <= 1);
  const pool = byRing.length > 0 ? byRing : others;
  // Bias toward closer neighbors for smooth navigation
  const sorted = [...pool].sort(
    (a, b) =>
      Math.hypot(a.x - origin.x, a.y - origin.y) -
      Math.hypot(b.x - origin.x, b.y - origin.y),
  );
  const top = sorted.slice(0, Math.min(4, sorted.length));
  return rng.pick(top.length > 0 ? top : [origin]);
}

export function generatePlanetQuestChains(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  state.quests = [];

  for (let pIdx = 0; pIdx < state.planets.length; pIdx++) {
    const planet = state.planets[pIdx];
    const ring = planet.ring;
    const neighbor = pickNeighborPlanet(state, planet, rng);

    // Step 1 (Intro): Gather & deliver rated base ore OR survey neighbor
    const step1Res: ResourceId = rng.pick(RAW_RESOURCES);
    const step1Qty = 4 + ring * 2;
    const step1Quality: ResourceQuality = ring >= 3 ? 'normal' : 'low';
    const step1UseProbe = pIdx % 2 === 1 && !neighbor.probed;

    const step1: Quest = step1UseProbe
      ? {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 0,
          chainLength: 3,
          isFinale: false,
          kind: 'probe',
          title: `Chart ${neighbor.name}`,
          description: `Launch a survey probe on ${neighbor.name}, then return to ${planet.name} for your payout.`,
          targetPlanetId: neighbor.id,
          objectiveDone: false,
          rewardCredits: 150 + ring * 65,
          rewardRp: 14 + ring * 5,
          status: 'available',
          tracked: false,
        }
      : {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 0,
          chainLength: 3,
          isFinale: false,
          kind: 'deliver',
          title: `${planet.name} Supply Order`,
          description: `Bring ${step1Qty} ${RESOURCES[step1Res].name} (${QUALITY_META[step1Quality].label}+ quality) back to ${planet.name}.`,
          targetPlanetId: planet.id,
          resourceId: step1Res,
          requiredQuality: step1Quality,
          amountRequired: step1Qty,
          objectiveDone: false,
          rewardCredits: Math.round(step1Qty * RESOURCES[step1Res].basePrice * 1.65 + ring * 65),
          rewardRp: 12 + ring * 5,
          status: 'available',
          tracked: false,
        };

    // Step 2 (Escalation): Bounty hunt OR Refined Alloys delivery
    const step2Target = pickNeighborPlanet(state, planet, rng, Math.min(4, ring + (pIdx % 2)));
    const step2Boss = BOUNTY_NAMES[(pIdx * 2) % BOUNTY_NAMES.length];
    const step2IsBounty = pIdx % 2 === 0;
    const step2AlloyQty = 3 + ring;
    const step2AlloyQ: ResourceQuality = ring >= 3 ? 'normal' : 'low';

    const step2: Quest = step2IsBounty
      ? {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 1,
          chainLength: 3,
          isFinale: false,
          kind: 'bounty',
          title: `Hunt: ${step2Boss}`,
          description: `Eliminate wanted raider ${step2Boss} near ${step2Target.name}, then fly back to ${planet.name} to collect.`,
          targetPlanetId: step2Target.id,
          bountyTargetName: step2Boss,
          bountySpawned: false,
          objectiveDone: false,
          rewardCredits: 280 + ring * 115,
          rewardRp: 22 + ring * 8,
          rewardRelics: 1,
          rewardPartRarity: ring >= 3 ? 'rare' : 'uncommon',
          status: 'available',
          tracked: false,
        }
      : {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 1,
          chainLength: 3,
          isFinale: false,
          kind: 'deliver',
          title: `Alloy Requisition`,
          description: `Refine and return ${step2AlloyQty} Refined Alloys (${QUALITY_META[step2AlloyQ].label}+) to ${planet.name}.`,
          targetPlanetId: planet.id,
          resourceId: 'alloys',
          requiredQuality: step2AlloyQ,
          amountRequired: step2AlloyQty,
          objectiveDone: false,
          rewardCredits: 260 + ring * 110,
          rewardRp: 20 + ring * 8,
          rewardRelics: 1,
          rewardPartRarity: 'uncommon',
          status: 'available',
          tracked: false,
        };

    // Step 3 (Chain Finale): High-Value Reward!
    const finaleBoss = BOUNTY_NAMES[(pIdx * 2 + 1) % BOUNTY_NAMES.length];
    const banditHoldouts = state.planets.filter(
      (p) => p.owner === 'bandit' && p.id !== planet.id,
    );
    const finaleHoldout =
      banditHoldouts.length > 0 && pIdx % 3 === 2
        ? rng.pick(banditHoldouts)
        : null;
    const finaleTarget = pickNeighborPlanet(state, planet, rng, Math.min(4, Math.max(2, ring)));
    const finaleRarity: Rarity = ring >= 2 ? 'relic' : 'rare';

    const step3: Quest = finaleHoldout
      ? {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 2,
          chainLength: 3,
          isFinale: true,
          kind: 'clear_holdout',
          title: `Finale: Liberate ${finaleHoldout.name}`,
          description: `Neutralize and colonize Raider Holdout ${finaleHoldout.name}, then return to ${planet.name} for the Grand Reward.`,
          targetPlanetId: finaleHoldout.id,
          objectiveDone: false,
          rewardCredits: 480 + ring * 210,
          rewardRp: 38 + ring * 14,
          rewardRelics: 2 + ring,
          rewardPartRarity: finaleRarity,
          status: 'available',
          tracked: false,
        }
      : {
          id: nextId('quest'),
          planetId: planet.id,
          chainIndex: 2,
          chainLength: 3,
          isFinale: true,
          kind: 'bounty',
          title: `Finale: Dread Boss ${finaleBoss}`,
          description: `Flush out and defeat elite raider ${finaleBoss} near ${finaleTarget.name}, then fly back to ${planet.name} for the Grand Reward!`,
          targetPlanetId: finaleTarget.id,
          bountyTargetName: finaleBoss,
          bountySpawned: false,
          objectiveDone: false,
          rewardCredits: 500 + ring * 225,
          rewardRp: 40 + ring * 15,
          rewardRelics: 2 + ring,
          rewardPartRarity: finaleRarity,
          status: 'available',
          tracked: false,
        };

    state.quests.push(step1, step2, step3);
  }
}

export function getPlanetQuestChain(state: GameState, planetId: string): Quest[] {
  return state.quests
    .filter((q) => q.planetId === planetId)
    .sort((a, b) => a.chainIndex - b.chainIndex);
}

export function getCurrentPlanetQuest(
  state: GameState,
  planetId: string,
): Quest | null {
  const chain = getPlanetQuestChain(state, planetId);
  return chain.find((q) => q.status !== 'completed') ?? null;
}

function hasDeliveryCargo(player: PlayerShip, quest: Quest): boolean {
  if (!quest.resourceId || !quest.amountRequired) return false;
  return (
    getResourceCountAtLeastQuality(
      player.cargo,
      quest.resourceId,
      quest.requiredQuality,
    ) >= quest.amountRequired
  );
}

export function acceptPlanetQuest(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet) return false;
  if (Math.hypot(player.x - planet.x, player.y - planet.y) > planet.orbitRadius + 55) {
    return false;
  }

  const quest = getCurrentPlanetQuest(state, planetId);
  if (!quest || quest.status !== 'available') return false;

  quest.status = 'active';
  const hasTracked = state.quests.some(
    (q) => (q.status === 'active' || q.status === 'ready_to_turn_in') && q.tracked,
  );
  if (!hasTracked) {
    quest.tracked = true;
  }

  // Check if objective is already satisfied on acceptance
  if (quest.kind === 'deliver' || quest.kind === 'smuggle') {
    if (hasDeliveryCargo(player, quest)) {
      quest.objectiveDone = true;
      quest.status = 'ready_to_turn_in';
    }
  } else if (quest.kind === 'probe') {
    const target = state.planets.find((p) => p.id === quest.targetPlanetId);
    if (target?.probed) {
      quest.objectiveDone = true;
      quest.status = 'ready_to_turn_in';
    }
  } else if (quest.kind === 'clear_holdout') {
    const target = state.planets.find((p) => p.id === quest.targetPlanetId);
    if (target?.owner === 'player') {
      quest.objectiveDone = true;
      quest.status = 'ready_to_turn_in';
    }
  }

  emit({
    kind: 'quest',
    text: `Accepted at ${planet.name}: ${quest.title} (Step ${quest.chainIndex + 1}/${quest.chainLength})`,
    worldX: planet.x,
    worldY: planet.y,
  });
  return true;
}

export function claimPlanetQuest(
  state: GameState,
  player: PlayerShip,
  planetId: string,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const planet = state.planets.find((p) => p.id === planetId);
  if (!planet) return false;
  if (Math.hypot(player.x - planet.x, player.y - planet.y) > planet.orbitRadius + 55) {
    return false;
  }

  const quest = getCurrentPlanetQuest(state, planetId);
  if (!quest || (quest.status !== 'active' && quest.status !== 'ready_to_turn_in')) {
    return false;
  }

  if (quest.kind === 'deliver' || quest.kind === 'smuggle') {
    if (!hasDeliveryCargo(player, quest)) return false;
    removeCargo(
      player.cargo,
      quest.resourceId!,
      quest.amountRequired!,
      undefined,
      quest.requiredQuality,
    );
    quest.objectiveDone = true;
  } else if (!quest.objectiveDone) {
    return false;
  }

  quest.status = 'completed';
  quest.tracked = false;

  player.credits += quest.rewardCredits;
  player.stats.creditsEarned += quest.rewardCredits;
  player.researchPoints += quest.rewardRp;
  if (quest.kind === 'bounty') {
    player.stats.bountiesClaimed += 1;
  }

  let extraMsg = '';
  if (quest.rewardRelics && quest.rewardRelics > 0) {
    addCargo(player.cargo, 'relics', quest.rewardRelics);
    extraMsg += `, +${quest.rewardRelics} QRL`;
  }

  if (quest.rewardPartRarity) {
    const tier = Math.max(1, Math.min(4, planet.ring + (quest.isFinale ? 1 : 0)));
    const part = generateShipPart(
      rng,
      nextId('part'),
      tier,
      quest.isFinale ? 0.25 : 0.05,
      undefined,
      quest.rewardPartRarity,
    );
    player.inventory.push(part);
    extraMsg += `, +${part.name}`;
  }

  const finaleTag = quest.isFinale ? '★ CHAIN FINALE COMPLETE: ' : 'Quest complete: ';
  emit({
    kind: 'quest',
    text: `${finaleTag}${quest.title} (+${quest.rewardCredits} CR, +${quest.rewardRp} RP${extraMsg})`,
    sfx: quest.isFinale ? 'victory' : 'loot',
    worldX: planet.x,
    worldY: planet.y,
  });

  // Auto-track next active/ready quest if any
  const nextActive = state.quests.find(
    (q) => q.status === 'active' || q.status === 'ready_to_turn_in',
  );
  if (nextActive) {
    nextActive.tracked = true;
  }

  return true;
}

export function trackQuest(state: GameState, questId: string): void {
  const target = state.quests.find((q) => q.id === questId);
  if (!target || target.status === 'completed' || target.status === 'available') return;
  for (const q of state.quests) {
    q.tracked = q.id === questId;
  }
}

export function onPlanetProbedForQuest(
  state: GameState,
  probedPlanet: Planet,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const quest of state.quests) {
    if (quest.status !== 'active' || quest.kind !== 'probe') continue;
    if (quest.targetPlanetId !== probedPlanet.id) continue;
    quest.objectiveDone = true;
    quest.status = 'ready_to_turn_in';
    const giver = state.planets.find((p) => p.id === quest.planetId);
    emit({
      kind: 'quest',
      text: `Survey complete! Return to ${giver?.name ?? 'quest planet'} to claim your reward.`,
      sfx: 'probe',
      worldX: probedPlanet.x,
      worldY: probedPlanet.y,
    });
  }
}

export function onPlanetCapturedForQuest(
  state: GameState,
  capturedPlanet: Planet,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const quest of state.quests) {
    if (quest.status !== 'active' || quest.kind !== 'clear_holdout') continue;
    if (quest.targetPlanetId !== capturedPlanet.id) continue;
    quest.objectiveDone = true;
    quest.status = 'ready_to_turn_in';
    const giver = state.planets.find((p) => p.id === quest.planetId);
    emit({
      kind: 'quest',
      text: `${capturedPlanet.name} secured! Return to ${giver?.name ?? 'quest planet'} to claim your Grand Reward.`,
      sfx: 'loot',
      worldX: capturedPlanet.x,
      worldY: capturedPlanet.y,
    });
  }
}

export function onEnemyKilledForQuest(
  state: GameState,
  enemy: EnemyShip,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!enemy.bountyQuestId) return;
  const quest = state.quests.find((q) => q.id === enemy.bountyQuestId);
  if (!quest || quest.status === 'completed') return;
  quest.objectiveDone = true;
  quest.status = 'ready_to_turn_in';
  const giver = state.planets.find((p) => p.id === quest.planetId);
  emit({
    kind: 'quest',
    text: `${enemy.name} defeated! Fly back to ${giver?.name ?? 'quest planet'} to claim your reward.`,
    sfx: 'loot',
    worldX: enemy.x,
    worldY: enemy.y,
  });
}

function spawnBountyBossNear(
  state: GameState,
  quest: Quest,
  planet: Planet,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const angle = rng.range(0, Math.PI * 2);
  const dist = planet.orbitRadius + 140;
  const x = planet.x + Math.cos(angle) * dist;
  const y = planet.y + Math.sin(angle) * dist;
  const tier = Math.max(1, Math.min(4, planet.ring + (quest.isFinale ? 1 : 0)));
  const maxHp = 180 + tier * 115;
  const maxShield = 40 + tier * 20;

  const boss = createEnemyShip({
    id: nextId('enemy'),
    name: quest.bountyTargetName ?? 'Wanted Raider',
    kind: 'bounty',
    weaponArchetype: tier >= 3 ? 'missile' : 'rail',
    aoeShieldRadius: tier >= 3 ? 95 : undefined,
    aoeShieldDps: tier >= 3 ? 12 : undefined,
    faction: 'bandit',
    disposition: 'hostile',
    provoked: false,
    x,
    y,
    angle: angle + Math.PI,
    hp: maxHp,
    maxShield,
    speed: 175 + tier * 14,
    damage: 13 + tier * 5,
    range: 420,
    fireRate: 1.85,
    fireCooldown: 0.6,
    tier,
    homeX: planet.x,
    homeY: planet.y,
    bountyQuestId: quest.id,
    stolenCargo: [
      { id: 'alloys', quality: qualityForRing(tier), amount: rng.int(2, 4) },
    ],
  });

  state.enemies.push(boss);
  quest.bountySpawned = true;

  emit({
    kind: 'alert',
    text: `Bounty target sighted: ${boss.name} near ${planet.name}!`,
    sfx: 'alert',
    worldX: boss.x,
    worldY: boss.y,
  });
}

export function tickQuests(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  const players = Object.values(state.players);
  const localPlayer = state.players[state.localPlayerId] ?? players[0];

  for (const quest of state.quests) {
    if (quest.status !== 'active' && quest.status !== 'ready_to_turn_in') continue;

    if (quest.kind === 'bounty' && !quest.bountySpawned && !quest.objectiveDone) {
      const targetPlanet = state.planets.find((p) => p.id === quest.targetPlanetId);
      if (!targetPlanet) continue;
      for (const player of players) {
        if (!player.alive) continue;
        const dist = Math.hypot(player.x - targetPlanet.x, player.y - targetPlanet.y);
        if (dist <= 550) {
          spawnBountyBossNear(state, quest, targetPlanet, rng, nextId, emit);
          break;
        }
      }
    } else if ((quest.kind === 'deliver' || quest.kind === 'smuggle') && localPlayer) {
      const ready = hasDeliveryCargo(localPlayer, quest);
      quest.objectiveDone = ready;
      quest.status = ready ? 'ready_to_turn_in' : 'active';
    } else if (quest.kind === 'probe' && !quest.objectiveDone) {
      const targetPlanet = state.planets.find((p) => p.id === quest.targetPlanetId);
      if (targetPlanet?.probed) {
        quest.objectiveDone = true;
        quest.status = 'ready_to_turn_in';
      }
    } else if (quest.kind === 'clear_holdout' && !quest.objectiveDone) {
      const targetPlanet = state.planets.find((p) => p.id === quest.targetPlanetId);
      if (targetPlanet?.owner === 'player') {
        quest.objectiveDone = true;
        quest.status = 'ready_to_turn_in';
      }
    }
  }
}
