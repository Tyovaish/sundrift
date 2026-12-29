import {
  getResourceCountAtLeastQuality,
  QUALITY_META,
  RARITY_META,
  RESOURCES,
} from '../core/constants';
import type { GameState, PlanetQuestKind, PlayerShip, Quest } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getLocationById } from '../sim/economy';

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
 * Read-only Active Quest Log.
 * There is no generalized quest board — players accept and turn in quest chains
 * directly at each planet's Quest tab.
 */
export class QuestsSheet {
  private container: HTMLElement | null = null;
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(private readonly transport: IGameTransport) {}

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

    const activeHtml =
      activeQuests.length === 0
        ? `<div class="sd-card">
            <div class="sd-title">No Active Planet Quests</div>
            <div class="sd-sub" style="margin-top:4px;">
              Fly to any planet and open its <strong>Quest</strong> tab to accept its 3-step quest chain. Complete objectives and fly back to the planet to claim rewards.
            </div>
          </div>`
        : activeQuests.map((q) => this.renderQuestCard(state, player, q)).join('');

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
            <span class="sd-badge sage">+${q.rewardRp} RP</span>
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
    return `${qSig}::${JSON.stringify(player.cargo)}`;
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
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
