import { FACTIONS, RAW_RESOURCES, RESOURCES } from '../core/constants';
import type { SeededRng } from '../core/rng';
import type {
  EnemyShip,
  GameEvent,
  GameState,
  Planet,
  PlayerShip,
  Quest,
  QuestKind,
  Rarity,
  ResourceId,
} from '../core/types';
import { createEnemyShip } from './enemyFactory';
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
];

function buildQuestOfKind(
  state: GameState,
  kind: QuestKind,
  rng: SeededRng,
  nextId: (p: string) => string,
): Quest | null {
  const localPlayer = state.players[state.localPlayerId];
  const playerFaction = localPlayer?.faction ?? 'solstice';

  const friendlyPlanets = state.planets.filter((p) => p.owner === playerFaction);
  const nonOwnedPlanets = state.planets.filter((p) => p.owner !== playerFaction);
  const rivalPlanets = state.planets.filter(
    (p) => p.owner !== playerFaction && p.owner !== 'neutral',
  );
  const anyTargets = state.planets.filter((p) => p.ring >= 1);

  if (anyTargets.length === 0) return null;

  if (kind === 'delivery') {
    const source = friendlyPlanets[0] ?? state.planets[0];
    const candidates = state.planets.filter((p) => p.id !== source.id && p.ring <= 3);
    const target = rng.pick(candidates.length > 0 ? candidates : anyTargets);
    const res: ResourceId = rng.pick([...RAW_RESOURCES, 'alloys']);
    const amount = res === 'alloys' ? rng.int(3, 6) : rng.int(6, 12);
    const rewardCredits = Math.round(
      amount * RESOURCES[res].basePrice * 1.65 + target.ring * 75,
    );
    return {
      id: nextId('quest'),
      kind: 'delivery',
      title: `Supply Run: ${target.name}`,
      description: `Deliver ${amount} ${RESOURCES[res].name} (${RESOURCES[res].short}) to ${target.name}.`,
      targetPlanetId: target.id,
      sourcePlanetId: source.id,
      resourceId: res,
      amountRequired: amount,
      rewardCredits,
      rewardRp: 12 + target.ring * 6,
      accepted: false,
      completed: false,
      tracked: false,
    };
  }

  if (kind === 'smuggle') {
    const blackMarket = state.stations.find((s) => s.isBlackMarket);
    const candidates = state.planets.filter((p) => p.ring >= 2 && p.owner !== playerFaction);
    const target = rng.pick(candidates.length > 0 ? candidates : anyTargets);
    const amount = rng.int(3, 6);
    const rewardCredits = Math.round(
      amount * RESOURCES.contraband.basePrice * 1.85 + target.ring * 110,
    );
    return {
      id: nextId('quest'),
      kind: 'smuggle',
      title: `Midnight Freight: ${target.name}`,
      description: `Acquire ${amount} Drift Contraband (BLK) and smuggle it to ${target.name}.`,
      targetPlanetId: target.id,
      sourcePlanetId: blackMarket?.id,
      resourceId: 'contraband',
      amountRequired: amount,
      rewardCredits,
      rewardRp: 16 + target.ring * 8,
      rewardPartRarity: target.ring >= 3 ? 'rare' : 'uncommon',
      accepted: false,
      completed: false,
      tracked: false,
    };
  }

  if (kind === 'conquest') {
    const pool =
      rivalPlanets.length > 0
        ? rivalPlanets
        : nonOwnedPlanets.length > 0
          ? nonOwnedPlanets
          : anyTargets;
    const target = rng.pick(pool);
    return {
      id: nextId('quest'),
      kind: 'conquest',
      title: `Claim Sector: ${target.name}`,
      description: `Probe, break orbital defenses if hostile, and colonize or assimilate ${target.name}.`,
      targetPlanetId: target.id,
      rewardCredits: 260 + target.ring * 140,
      rewardRp: 24 + target.ring * 12,
      rewardPartRarity: target.ring >= 3 ? 'rare' : 'uncommon',
      accepted: false,
      completed: false,
      tracked: false,
    };
  }

  // bounty
  const pool = state.planets.filter((p) => p.ring >= 2);
  const target = rng.pick(pool.length > 0 ? pool : anyTargets);
  const bossName = rng.pick(BOUNTY_NAMES);
  const rarity: Rarity = target.ring >= 3 ? 'relic' : 'rare';
  return {
    id: nextId('quest'),
    kind: 'bounty',
    title: `Bounty: ${bossName}`,
    description: `Wanted raider last known near ${target.name} (Ring ${target.ring}). Fly close to flush them out.`,
    targetPlanetId: target.id,
    bountyTargetName: bossName,
    bountySpawned: false,
    rewardCredits: 320 + target.ring * 165,
    rewardRp: 22 + target.ring * 10,
    rewardPartRarity: rarity,
    accepted: false,
    completed: false,
    tracked: false,
  };
}

export function generateInitialQuests(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  state.quests = [];
  const kinds: QuestKind[] = ['delivery', 'bounty', 'smuggle', 'conquest', 'bounty'];
  for (const kind of kinds) {
    const q = buildQuestOfKind(state, kind, rng, nextId);
    if (q) state.quests.push(q);
  }
  // Auto-accept and track the opening delivery contract so the player has immediate guidance
  if (state.quests.length > 0) {
    state.quests[0].accepted = true;
    state.quests[0].tracked = true;
  }
}

export function refreshAvailableQuests(
  state: GameState,
  rng: SeededRng,
  nextId: (p: string) => string,
): void {
  // Keep accepted incomplete quests, replace unaccepted or completed ones up to 5 total
  const activeAccepted = state.quests.filter((q) => q.accepted && !q.completed);
  const needed = Math.max(0, 5 - activeAccepted.length);
  const kinds: QuestKind[] = ['delivery', 'bounty', 'smuggle', 'conquest', 'bounty'];
  const fresh: Quest[] = [];

  for (let i = 0; i < needed; i++) {
    const kind = kinds[i % kinds.length];
    const q = buildQuestOfKind(state, kind, rng, nextId);
    if (q) fresh.push(q);
  }

  state.quests = [...activeAccepted, ...fresh];
}

export function acceptQuest(
  state: GameState,
  questId: string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  const quest = state.quests.find((q) => q.id === questId);
  if (!quest || quest.accepted || quest.completed) return false;

  quest.accepted = true;
  const hasTracked = state.quests.some((q) => q.tracked && !q.completed);
  if (!hasTracked) {
    quest.tracked = true;
  }

  emit({
    kind: 'quest',
    text: `Contract accepted: ${quest.title}`,
  });
  return true;
}

export function trackQuest(state: GameState, questId: string): void {
  const target = state.quests.find((q) => q.id === questId);
  if (!target || target.completed) return;
  for (const q of state.quests) {
    q.tracked = q.id === questId;
  }
}

function awardQuestCompletion(
  state: GameState,
  quest: Quest,
  player: PlayerShip,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  quest.completed = true;
  quest.tracked = false;

  const faction = FACTIONS[player.faction];
  let credits = quest.rewardCredits;
  if (quest.kind === 'bounty') {
    credits = Math.round(credits * faction.bountyRewardMult);
    player.stats.bountiesClaimed += 1;
  } else if (quest.kind === 'smuggle') {
    credits = Math.round(credits * faction.contrabandProfitMult);
  }

  player.credits += credits;
  player.stats.creditsEarned += credits;
  player.researchPoints += quest.rewardRp;

  let partMsg = '';
  if (quest.rewardPartRarity) {
    const planet = state.planets.find((p) => p.id === quest.targetPlanetId);
    const tier = Math.max(1, Math.min(4, planet?.ring ?? 2));
    const part = generateShipPart(
      rng,
      nextId('part'),
      tier,
      faction.lootRarityBonus,
      undefined,
      quest.rewardPartRarity,
    );
    player.inventory.push(part);
    partMsg = ` + ${part.name}`;
  }

  emit({
    kind: 'quest',
    text: `Contract complete: ${quest.title} (+${credits} CR, +${quest.rewardRp} RP${partMsg})`,
    sfx: 'loot',
    worldX: player.x,
    worldY: player.y,
  });

  // Auto-track next accepted incomplete quest if any
  const nextQuest = state.quests.find((q) => q.accepted && !q.completed);
  if (nextQuest) {
    nextQuest.tracked = true;
  }
}

export function tryCompleteDeliveryAt(
  state: GameState,
  player: PlayerShip,
  locationId: string,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): boolean {
  let completedAny = false;
  for (const quest of state.quests) {
    if (!quest.accepted || quest.completed) continue;
    if (quest.kind !== 'delivery' && quest.kind !== 'smuggle') continue;
    if (quest.targetPlanetId !== locationId) continue;
    if (!quest.resourceId || !quest.amountRequired) continue;

    const held = player.cargo[quest.resourceId] ?? 0;
    if (held < quest.amountRequired) continue;

    player.cargo[quest.resourceId] = held - quest.amountRequired;
    awardQuestCompletion(state, quest, player, rng, nextId, emit);
    completedAny = true;
  }
  return completedAny;
}

export function onPlanetCapturedForQuest(
  state: GameState,
  planet: Planet,
  player: PlayerShip,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  for (const quest of state.quests) {
    if (!quest.accepted || quest.completed) continue;
    if (quest.kind !== 'conquest') continue;
    if (quest.targetPlanetId !== planet.id) continue;
    awardQuestCompletion(state, quest, player, rng, nextId, emit);
  }
}

export function onEnemyKilledForQuest(
  state: GameState,
  enemy: EnemyShip,
  player: PlayerShip,
  rng: SeededRng,
  nextId: (p: string) => string,
  emit: (ev: Omit<GameEvent, 'id' | 'time'>) => void,
): void {
  if (!enemy.bountyQuestId) return;
  const quest = state.quests.find((q) => q.id === enemy.bountyQuestId);
  if (!quest || quest.completed) return;
  awardQuestCompletion(state, quest, player, rng, nextId, emit);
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
  const tier = Math.max(1, Math.min(4, planet.ring));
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
    stolenCargo: { alloys: rng.int(2, 4) },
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

  for (const quest of state.quests) {
    if (!quest.accepted || quest.completed) continue;

    const planet = state.planets.find((p) => p.id === quest.targetPlanetId);
    if (!planet) continue;

    if (quest.kind === 'bounty' && !quest.bountySpawned) {
      for (const player of players) {
        if (!player.alive) continue;
        const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
        if (dist <= 550) {
          spawnBountyBossNear(state, quest, planet, rng, nextId, emit);
          break;
        }
      }
    } else if (quest.kind === 'delivery' || quest.kind === 'smuggle') {
      for (const player of players) {
        if (!player.alive) continue;
        const dist = Math.hypot(player.x - planet.x, player.y - planet.y);
        if (dist <= planet.orbitRadius + 30) {
          tryCompleteDeliveryAt(state, player, planet.id, rng, nextId, emit);
        }
      }
    } else if (quest.kind === 'conquest') {
      for (const player of players) {
        if (planet.owner === player.faction) {
          onPlanetCapturedForQuest(state, planet, player, rng, nextId, emit);
          break;
        }
      }
    }
  }
}
