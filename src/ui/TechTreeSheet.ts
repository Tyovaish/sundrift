import { TECH_TREE } from '../core/constants';
import type { GameState, PlayerShip, TechBranch, TechNodeDef } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { canUnlockTech, hasTech } from '../sim/techTree';

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class TechTreeSheet {
  private container: HTMLElement | null = null;
  private activeBranch: TechBranch = 'colony';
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

    const nodes = TECH_TREE.filter((n) => n.branch === this.activeBranch);
    const tiers = Array.from(new Set(nodes.map((n) => n.tier))).sort((a, b) => a - b);

    const tierHtml = tiers
      .map((tier) => {
        const tierNodes = nodes.filter((n) => n.tier === tier);
        const cards = tierNodes
          .map((node) => this.renderTechNode(state, player, node))
          .join('');
        return `
          <div class="sd-section-hdr">Tier ${tier}</div>
          <div class="sd-stack">${cards}</div>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <span class="sd-title">Research & Frontier Tech</span>
            <div class="sd-row" style="gap:10px;">
              <span class="sd-mono" style="font-size:12px;color:#7ea88e;">${Math.floor(player.researchPoints)} RP</span>
              <span class="sd-mono" style="font-size:12px;color:#e8a863;">${Math.floor(player.credits)} CR</span>
            </div>
          </div>
        </div>

        <div class="sd-tabs">
          <button type="button" class="sd-tab ${this.activeBranch === 'colony' ? 'active' : ''}" data-tech-branch="colony">Colony</button>
          <button type="button" class="sd-tab ${this.activeBranch === 'ship' ? 'active' : ''}" data-tech-branch="ship">Ship</button>
          <button type="button" class="sd-tab ${this.activeBranch === 'relay' ? 'active' : ''}" data-tech-branch="relay">Relay</button>
        </div>

        ${tierHtml}
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container, state);
  }

  private renderTechNode(
    state: GameState,
    player: PlayerShip,
    node: TechNodeDef,
  ): string {
    const unlocked = hasTech(state, node.id);
    const missingReqs = node.requires.filter((reqId) => !hasTech(state, reqId));
    const check = canUnlockTech(state, player, node.id);

    let statusBadge = '';
    let cardClass = '';
    if (unlocked) {
      statusBadge = `<span class="sd-badge sage">Unlocked</span>`;
      cardClass = 'sage';
    } else if (missingReqs.length > 0) {
      const reqNames = missingReqs
        .map((id) => TECH_TREE.find((t) => t.id === id)?.name ?? id)
        .join(', ');
      statusBadge = `<span class="sd-badge terra">Locked — requires ${esc(reqNames)}</span>`;
    } else {
      statusBadge = `<span class="sd-badge amber">Available</span>`;
      cardClass = 'amber';
    }

    const hasRp = player.researchPoints >= node.costRp;
    const hasCr = player.credits >= node.costCredits;

    return `
      <div class="sd-card ${cardClass}">
        <div class="sd-between" style="align-items:flex-start;">
          <div class="sd-title">${esc(node.name)}</div>
          ${statusBadge}
        </div>
        <div class="sd-sub" style="margin:6px 0 9px;">${esc(node.description)}</div>
        <div class="sd-between">
          <div class="sd-row sd-mono" style="font-size:11px;">
            <span style="color:${unlocked || hasRp ? '#7ea88e' : '#f0957f'};">${node.costRp} RP</span>
            <span style="color:#a9b0c2;">·</span>
            <span style="color:${unlocked || hasCr ? '#e8a863' : '#f0957f'};">${node.costCredits} CR</span>
          </div>
          ${
            unlocked
              ? `<span class="sd-mono" style="font-size:11px;color:#7ea88e;">ACTIVE</span>`
              : `<button type="button" class="sd-btn sm primary" data-unlock-tech="${esc(node.id)}" ${check.ok ? '' : 'disabled'}>
                  Research
                </button>`
          }
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    return `${this.activeBranch}:${Math.floor(player.researchPoints)}:${Math.floor(player.credits)}:${state.unlockedTechs.join(',')}`;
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

    container.querySelectorAll<HTMLElement>('[data-tech-branch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const branch = btn.dataset.techBranch as TechBranch | undefined;
        if (!branch) return;
        this.activeBranch = branch;
        this.lastSig = '';
        this.lastRenderMs = 0;
        this.render(container, this.transport.getState());
      });
    });

    container.querySelectorAll<HTMLElement>('[data-unlock-tech]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const techId = btn.dataset.unlockTech;
        if (!techId) return;
        this.dispatchAndRefresh(state, {
          type: 'unlock_tech',
          playerId: pid,
          techId,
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
