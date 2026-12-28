import { RARITY_META, RESOURCES } from '../core/constants';
import type { GameState, PlayerShip, Quest, QuestKind } from '../core/types';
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

function questKindMeta(kind: QuestKind): { label: string; badgeClass: string } {
  switch (kind) {
    case 'delivery':
      return { label: 'DELIVERY', badgeClass: 'sage' };
    case 'smuggle':
      return { label: 'SMUGGLE', badgeClass: 'amber' };
    case 'conquest':
      return { label: 'CONQUEST', badgeClass: 'ice' };
    case 'bounty':
      return { label: 'BOUNTY', badgeClass: 'terra' };
  }
}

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

    const activeQuests = state.quests.filter((q) => q.accepted && !q.completed);
    const availableQuests = state.quests.filter((q) => !q.accepted && !q.completed);

    const activeHtml =
      activeQuests.length === 0
        ? `<div class="sd-card"><div class="sd-sub">No active missions. Accept a contract below to begin.</div></div>`
        : activeQuests.map((q) => this.renderQuestCard(state, player, q, true)).join('');

    const availableHtml =
      availableQuests.length === 0
        ? `<div class="sd-card"><div class="sd-sub">Contract board empty. Tap Refresh Board to pull new frontier leads.</div></div>`
        : availableQuests.map((q) => this.renderQuestCard(state, player, q, false)).join('');

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-section-hdr">Active Missions (${activeQuests.length})</div>
        <div class="sd-stack">${activeHtml}</div>

        <div class="sd-between" style="margin-top:6px;">
          <div class="sd-section-hdr" style="margin:0;">Available Contracts (${availableQuests.length})</div>
          <button type="button" class="sd-btn sm" id="btn-refresh-quests">Refresh Board</button>
        </div>
        <div class="sd-stack">${availableHtml}</div>
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private renderQuestCard(
    state: GameState,
    player: PlayerShip,
    q: Quest,
    isActive: boolean,
  ): string {
    const meta = questKindMeta(q.kind);
    const targetName = getLocationById(state, q.targetPlanetId)?.name ?? q.targetPlanetId;
    const sourceName = q.sourcePlanetId
      ? getLocationById(state, q.sourcePlanetId)?.name ?? q.sourcePlanetId
      : null;

    let progressLine = '';
    if (q.kind === 'bounty') {
      progressLine = `<div class="sd-sub" style="margin-top:5px;color:#f0957f;">
        Last Known Location: near <strong>${esc(targetName)}</strong>${q.bountyTargetName ? ` · Target: ${esc(q.bountyTargetName)}` : ''}
      </div>`;
    } else if ((q.kind === 'delivery' || q.kind === 'smuggle') && q.resourceId && q.amountRequired) {
      const held = player.cargo[q.resourceId] ?? 0;
      const resMeta = RESOURCES[q.resourceId];
      progressLine = `<div class="sd-sub" style="margin-top:5px;">
        ${sourceName ? `From <strong>${esc(sourceName)}</strong> → ` : ''}Deliver <strong>${q.amountRequired} ${esc(resMeta.name)}</strong> to <strong>${esc(targetName)}</strong>
        <span class="sd-mono" style="color:${held >= q.amountRequired ? '#7ea88e' : '#e8a863'};"> (${held}/${q.amountRequired} in hold)</span>
      </div>`;
    } else {
      progressLine = `<div class="sd-sub" style="margin-top:5px;">Target World: <strong>${esc(targetName)}</strong></div>`;
    }

    const partBadge = q.rewardPartRarity
      ? `<span class="sd-badge" style="color:${esc(RARITY_META[q.rewardPartRarity].color)};border-color:${esc(RARITY_META[q.rewardPartRarity].color)};">+${esc(RARITY_META[q.rewardPartRarity].name)} Part</span>`
      : '';

    return `
      <div class="sd-card ${isActive && q.tracked ? 'amber' : ''}">
        <div class="sd-between">
          <div class="sd-title">${esc(q.title)}</div>
          <span class="sd-badge ${esc(meta.badgeClass)}">${esc(meta.label)}</span>
        </div>

        <div class="sd-sub" style="margin-top:4px;">${esc(q.description)}</div>
        ${progressLine}

        <div class="sd-between" style="margin-top:9px;">
          <div class="sd-row" style="gap:5px;">
            <span class="sd-badge amber">+${q.rewardCredits} CR</span>
            <span class="sd-badge sage">+${q.rewardRp} RP</span>
            ${partBadge}
          </div>

          ${
            isActive
              ? `<button type="button" class="sd-btn sm ${q.tracked ? 'primary' : ''}" data-track-quest="${esc(q.id)}">
                  ${q.tracked ? 'Tracking' : 'Track'}
                </button>`
              : `<button type="button" class="sd-btn sm sage" data-accept-quest="${esc(q.id)}">
                  Accept
                </button>`
          }
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const qSig = state.quests
      .map((q) => `${q.id}:${q.accepted ? 1 : 0}:${q.completed ? 1 : 0}:${q.tracked ? 1 : 0}:${q.bountySpawned ? 1 : 0}`)
      .join('|');
    const cSig = Object.values(player.cargo).join(',');
    return `${qSig}::${cSig}`;
  }

  private dispatchAndRefresh(state: GameState, cmd: Parameters<IGameTransport['sendCommand']>[0]): void {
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

    container.querySelectorAll<HTMLElement>('[data-accept-quest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const questId = btn.dataset.acceptQuest;
        if (!questId) return;
        this.dispatchAndRefresh(state, {
          type: 'accept_quest',
          playerId: pid,
          questId,
        });
      });
    });

    container.querySelector('#btn-refresh-quests')?.addEventListener('click', () => {
      this.dispatchAndRefresh(state, {
        type: 'refresh_quests',
        playerId: pid,
      });
    });
  }

  destroy(): void {
    this.container = null;
    this.lastSig = '';
    this.lastRenderMs = 0;
  }
}
