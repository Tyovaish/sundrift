import {
  getResourceCountAtLeastQuality,
  QUALITY_META,
  RARITY_META,
  RESOURCES,
} from '../core/constants';
import type { GameState, PlanetQuestKind, PlayerShip, Quest } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getLocationById } from '../sim/economy';
import { getCurrentPlanetQuest } from '../sim/quests';

export interface QuestsSheetCallbacks {
  onTrackLocation?: (locationId: string) => void;
}

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function questKindMeta(kind: PlanetQuestKind): { label: string; badgeClass: string } {
  switch (kind) {
    case 'deliver':
      return { label: 'DELIVERY', badgeClass: 'sage' };
    case 'smuggle':
      return { label: 'SMUGGLE', badgeClass: 'amber' };
    case 'probe':
      return { label: 'SURVEY', badgeClass: 'ice' };
    case 'clear_holdout':
      return { label: 'LIBERATE', badgeClass: 'terra' };
    case 'bounty':
      return { label: 'BOUNTY', badgeClass: 'terra' };
  }
}

/**
 * Active Quest Log + Discovery Guide for available planet quest chains.
 * Players accept and turn in quest chains directly at each planet's Quest tab.
 */
export class QuestsSheet {
  private container: HTMLElement | null = null;
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: QuestsSheetCallbacks = {},
  ) {}

  render(container: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    if (!player) return;

    const now = performance.now();
    if (this.container === container && now - this.lastRenderMs < 400 && this.lastSig !== '') {
      return;
    }

    const sig = this.computeSignature(state, player);
    if (this.container === container && sig === this.lastSig) {
      return;
    }

    this.container = container;
    this.lastSig = sig;
    this.lastRenderMs = now;
    const prevScroll = container.scrollTop;

    const activeQuests = state.quests.filter(
      (q) => q.status === 'active' || q.status === 'ready_to_turn_in',
    );
    const completedChains = state.planets.filter((p) => {
      const chain = state.quests.filter((q) => q.planetId === p.id);
      return chain.length > 0 && chain.every((q) => q.status === 'completed');
    }).length;

    const availableAtDiscovered = state.planets
      .filter((p) => p.discovered)
      .map((planet) => ({
        planet,
        quest: getCurrentPlanetQuest(state, planet.id),
      }))
      .filter((entry): entry is { planet: typeof entry.planet; quest: Quest } =>
        Boolean(entry.quest && entry.quest.status === 'available'),
      )
      .sort((a, b) => {
        const ringDiff = a.planet.ring - b.planet.ring;
        if (ringDiff !== 0) return ringDiff;
        const da = Math.hypot(a.planet.x - player.x, a.planet.y - player.y);
        const db = Math.hypot(b.planet.x - player.x, b.planet.y - player.y);
        return da - db;
      });

    const activeHtml =
      activeQuests.length === 0
        ? `<div class="sd-card">
            <div class="sd-title">No Active Planet Quests</div>
            <div class="sd-sub" style="margin-top:4px;">
              Track any discovered world below and open its <strong>Quest</strong> tab on arrival to earn fast Credits, Quantum Relics, and Rare/Relic ship gear.
            </div>
          </div>`
        : activeQuests.map((q) => this.renderQuestCard(state, player, q)).join('');

    const availableHtml =
      availableAtDiscovered.length === 0
        ? ''
        : `
          <div class="sd-section-hdr" style="margin-top:4px;">Available at Discovered Worlds (${availableAtDiscovered.length})</div>
          <div class="sd-stack">
            ${availableAtDiscovered
              .slice(0, 8)
              .map(({ planet, quest }) => {
                const meta = questKindMeta(quest.kind);
                const dist = Math.round(Math.hypot(planet.x - player.x, planet.y - player.y));
                const relicBadge =
                  quest.rewardRelics && quest.rewardRelics > 0
                    ? `<span class="sd-badge ice">+${quest.rewardRelics} QRL</span>`
                    : '';
                const partBadge = quest.rewardPartRarity
                  ? `<span class="sd-badge" style="color:${esc(RARITY_META[quest.rewardPartRarity].color)};border-color:${esc(RARITY_META[quest.rewardPartRarity].color)};">+${esc(RARITY_META[quest.rewardPartRarity].name)} Part</span>`
                  : '';
                return `
                  <div class="sd-card" style="padding:10px 11px;">
                    <div class="sd-between">
                      <div class="sd-row" style="gap:5px;">
                        <span class="sd-badge ${quest.isFinale ? 'amber' : ''}">Step ${quest.chainIndex + 1}/${quest.chainLength}${quest.isFinale ? ' ★' : ''}</span>
                        <span class="sd-badge ${esc(meta.badgeClass)}">${esc(meta.label)}</span>
                      </div>
                      <span class="sd-mono" style="font-size:10px;color:#a9b0c2;">R${planet.ring} · ${dist}m</span>
                    </div>
                    <div class="sd-title" style="margin-top:5px;">${esc(planet.name)} · ${esc(quest.title)}</div>
                    <div class="sd-between" style="margin-top:7px;">
                      <div class="sd-row" style="gap:5px;">
                        <span class="sd-badge amber">+${quest.rewardCredits} CR</span>
                        ${relicBadge}
                        ${partBadge}
                      </div>
                      <button type="button" class="sd-btn sm amber" data-track-quest-planet="${esc(planet.id)}">
                        Track Planet
                      </button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Active Planet Quests (${activeQuests.length})</div>
              <div class="sd-sub">Accept &amp; turn in chains at each planet's Quest tab.</div>
            </div>
            <span class="sd-badge amber">${completedChains}/${state.planets.length} Chains</span>
          </div>
        </div>

        <div class="sd-stack">${activeHtml}</div>
        ${availableHtml}
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private renderQuestCard(
    state: GameState,
    player: PlayerShip,
    q: Quest,
  ): string {
    const meta = questKindMeta(q.kind);
    const giverName = getLocationById(state, q.planetId)?.name ?? q.planetId;
    const targetName = getLocationById(state, q.targetPlanetId)?.name ?? q.targetPlanetId;
    const isReady = q.status === 'ready_to_turn_in';

    let progressLine = '';
    if (isReady) {
      progressLine = `<div class="sd-sub" style="margin-top:6px;color:#7ea88e;font-weight:600;">
        ★ Objective Complete — Fly back to <strong>${esc(giverName)}</strong> &amp; open Quest tab to claim reward!
      </div>`;
    } else if (q.kind === 'bounty') {
      progressLine = `<div class="sd-sub" style="margin-top:5px;color:#f0957f;">
        Target near <strong>${esc(targetName)}</strong>${q.bountyTargetName ? ` · ${esc(q.bountyTargetName)}` : ''}
      </div>`;
    } else if ((q.kind === 'deliver' || q.kind === 'smuggle') && q.resourceId && q.amountRequired) {
      const held = getResourceCountAtLeastQuality(
        player.cargo,
        q.resourceId,
        q.requiredQuality,
      );
      const resMeta = RESOURCES[q.resourceId];
      const qLabel = q.requiredQuality ? ` (${QUALITY_META[q.requiredQuality].label}+)` : '';
      progressLine = `<div class="sd-sub" style="margin-top:5px;">
        Deliver <strong>${q.amountRequired} ${esc(resMeta.name)}${esc(qLabel)}</strong> to <strong>${esc(giverName)}</strong>
        <span class="sd-mono" style="color:${held >= q.amountRequired ? '#7ea88e' : '#e8a863'};"> (${held}/${q.amountRequired} in hold)</span>
      </div>`;
    } else if (q.kind === 'probe') {
      progressLine = `<div class="sd-sub" style="margin-top:5px;">Survey World: <strong>${esc(targetName)}</strong>, then return to <strong>${esc(giverName)}</strong></div>`;
    } else {
      progressLine = `<div class="sd-sub" style="margin-top:5px;">Liberate World: <strong>${esc(targetName)}</strong>, then return to <strong>${esc(giverName)}</strong></div>`;
    }

    const partBadge = q.rewardPartRarity
      ? `<span class="sd-badge" style="color:${esc(RARITY_META[q.rewardPartRarity].color)};border-color:${esc(RARITY_META[q.rewardPartRarity].color)};">+${esc(RARITY_META[q.rewardPartRarity].name)} Part</span>`
      : '';
    const relicBadge =
      q.rewardRelics && q.rewardRelics > 0
        ? `<span class="sd-badge ice">+${q.rewardRelics} QRL</span>`
        : '';

    return `
      <div class="sd-card ${isReady ? 'sage' : q.tracked ? 'amber' : ''}">
        <div class="sd-between">
          <div class="sd-row" style="gap:6px;">
            <span class="sd-badge ${q.isFinale ? 'amber' : ''}">Step ${q.chainIndex + 1}/${q.chainLength}${q.isFinale ? ' · FINALE' : ''}</span>
            <span class="sd-badge ${esc(meta.badgeClass)}">${esc(meta.label)}</span>
          </div>
          <span class="sd-sub" style="font-size:11px;">From ${esc(giverName)}</span>
        </div>

        <div class="sd-title" style="margin-top:6px;">${esc(q.title)}</div>
        <div class="sd-sub" style="margin-top:3px;">${esc(q.description)}</div>
        ${progressLine}

        <div class="sd-between" style="margin-top:9px;">
          <div class="sd-row" style="gap:5px;">
            <span class="sd-badge amber">+${q.rewardCredits} CR</span>
            ${relicBadge}
            ${partBadge}
          </div>

          <button type="button" class="sd-btn sm ${q.tracked ? 'primary' : ''}" data-track-quest="${esc(q.id)}">
            ${q.tracked ? 'Tracking' : 'Track'}
          </button>
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const qSig = state.quests
      .filter((q) => q.status === 'active' || q.status === 'ready_to_turn_in')
      .map((q) => `${q.id}:${q.status}:${q.tracked ? 1 : 0}:${q.bountySpawned ? 1 : 0}`)
      .join('|');
    const discSig = state.planets
      .filter((p) => p.discovered)
      .map((p) => `${p.id}:${getCurrentPlanetQuest(state, p.id)?.id ?? 'done'}`)
      .join(',');
    return `${qSig}::${discSig}::${JSON.stringify(player.cargo)}`;
  }

  private dispatchAndRefresh(
    state: GameState,
    cmd: Parameters<IGameTransport['sendCommand']>[0],
  ): void {
    this.transport.sendCommand(cmd);
    this.lastSig = '';
    this.lastRenderMs = 0;
    if (this.container) {
      this.render(this.container, this.transport.getState() ?? state);
    }
  }

  private bindEvents(container: HTMLElement, state: GameState): void {
    const pid = state.localPlayerId;

    container.querySelectorAll<HTMLElement>('[data-track-quest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const questId = btn.dataset.trackQuest;
        if (!questId) return;
        this.dispatchAndRefresh(state, {
          type: 'track_quest',
          playerId: pid,
          questId,
        });
      });
    });

    container.querySelectorAll<HTMLElement>('[data-track-quest-planet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planetId = btn.dataset.trackQuestPlanet;
        if (!planetId) return;
        this.callbacks.onTrackLocation?.(planetId);
      });
    });
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
