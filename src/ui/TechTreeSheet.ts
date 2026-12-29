import { TECH_BRANCH_META, TECH_BRANCH_ORDER, TECH_TREE } from '../core/constants';
import type { GameState, Planet, PlayerShip, TechBranch, TechNodeDef } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import { getTechProgress, hasTech } from '../sim/techTree';

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface TechTreeSheetCallbacks {
  onTrackLocation?: (locationId: string) => void;
}

const ROUTE_TECH_BADGE: Record<string, string> = {
  col_logistics: 'Unlocks 3 Routes',
  col_freight_grid: '+2 Routes',
  col_refining: '+2 Routes',
  rel_convoys: '+3 Routes',
};

/**
 * Read-only Total Tech Overview embedded inside the Map hub.
 * Tech research itself is assigned and funded at player Science colonies.
 */
export class TechTreeSheet {
  private container: HTMLElement | null = null;
  private activeBranch: TechBranch = 'colony';
  private lastSig = '';
  private lastRenderMs = 0;

  constructor(
    private readonly transport: IGameTransport,
    private readonly callbacks: TechTreeSheetCallbacks = {},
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

    const scienceColonies = state.planets.filter(
      (p) => p.owner === 'player' && p.focus === 'science',
    );
    const nodes = TECH_TREE.filter((n) => n.branch === this.activeBranch);
    const tiers = Array.from(new Set(nodes.map((n) => n.tier))).sort((a, b) => a - b);

    const tierHtml = tiers
      .map((tier) => {
        const tierNodes = nodes.filter((n) => n.tier === tier);
        const cards = tierNodes
          .map((node) => this.renderTechNode(state, scienceColonies, node))
          .join('');
        return `
          <div class="sd-section-hdr">Tier ${tier}</div>
          <div class="sd-stack">${cards}</div>
        `;
      })
      .join('');

    const sciSummaryHtml =
      scienceColonies.length === 0
        ? `<div class="sd-sub" style="margin-top:6px;">
            No Science colonies online yet. Colonize a world with the <strong>Science</strong> specialization and dock there to choose a research tree and fund technologies with Quantum Relics.
          </div>`
        : `<div class="sd-stack" style="gap:6px;margin-top:8px;">
            ${scienceColonies
              .map((p) => {
                const branchLabel = p.scienceBranch
                  ? TECH_BRANCH_META[p.scienceBranch].short
                  : 'Unassigned';
                const targetNode = p.scienceTargetTechId
                  ? TECH_TREE.find((t) => t.id === p.scienceTargetTechId)
                  : null;
                const progressStr = targetNode
                  ? `${targetNode.name} (${getTechProgress(state, targetNode.id)}/${targetNode.costRelics} QRL)`
                  : p.scienceBranch
                    ? 'Select next tech at colony'
                    : 'Choose focus tree at colony';
                return `
                  <div class="sd-between" style="padding:6px 8px;border-radius:9px;background:rgba(16,19,29,0.72);border:1px solid rgba(136,183,196,0.22);">
                    <div class="sd-row" style="gap:6px;min-width:0;">
                      ${getColonyFocusIconSvg('science', 14)}
                      <div style="min-width:0;">
                        <div style="font-size:12px;font-weight:600;color:#f2e7d3;">${esc(p.name)}</div>
                        <div class="sd-sub" style="font-size:11px;">${esc(progressStr)}</div>
                      </div>
                    </div>
                    <div class="sd-row" style="gap:5px;flex-shrink:0;">
                      <span class="sd-badge ${p.scienceBranch ? 'ice' : 'amber'}">${esc(branchLabel)}</span>
                      <button type="button" class="sd-btn sm" data-track-sci-colony="${esc(p.id)}">Track</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    const branchTabs = TECH_BRANCH_ORDER.map((branch) => {
      const meta = TECH_BRANCH_META[branch];
      const totalInBranch = TECH_TREE.filter((t) => t.branch === branch).length;
      const unlockedInBranch = TECH_TREE.filter(
        (t) => t.branch === branch && hasTech(state, t.id),
      ).length;
      return `
        <button type="button" class="sd-tab ${this.activeBranch === branch ? 'active' : ''}" data-tech-branch="${branch}">
          <span>${esc(meta.short)}</span>
          <span class="sd-mono" style="font-size:10px;opacity:0.8;">${unlockedInBranch}/${totalInBranch}</span>
        </button>
      `;
    }).join('');

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Total Frontier Tech</div>
              <div class="sd-sub">Assign research trees &amp; spend Quantum Relics at Science colonies.</div>
            </div>
            <div class="sd-row" style="gap:8px;">
              <span class="sd-badge sage">${state.unlockedTechs.length}/${TECH_TREE.length}</span>
              <span class="sd-badge ice" style="gap:4px;">
                ${getResourceIconSvg('relics', 12)}
                <span>${Math.floor(player.cargo.relics ?? 0)} QRL</span>
              </span>
            </div>
          </div>
          ${sciSummaryHtml}
        </div>

        <div class="sd-tabs">${branchTabs}</div>

        ${tierHtml}
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container);
  }

  private renderTechNode(
    state: GameState,
    scienceColonies: Planet[],
    node: TechNodeDef,
  ): string {
    const unlocked = hasTech(state, node.id);
    const missingReqs = node.requires.filter((reqId) => !hasTech(state, reqId));
    const progress = getTechProgress(state, node.id);
    const activeColony = scienceColonies.find((p) => p.scienceTargetTechId === node.id);
    const pct = Math.min(100, Math.round((progress / Math.max(1, node.costRelics)) * 100));
    const routeTag = ROUTE_TECH_BADGE[node.id];

    let statusBadge = '';
    let cardClass = '';
    if (unlocked) {
      statusBadge = `<span class="sd-badge sage">Unlocked</span>`;
      cardClass = 'sage';
    } else if (activeColony) {
      statusBadge = `<span class="sd-badge ice">Researching · ${esc(activeColony.name)}</span>`;
      cardClass = 'amber';
    } else if (missingReqs.length > 0) {
      const reqNames = missingReqs
        .map((id) => TECH_TREE.find((t) => t.id === id)?.name ?? id)
        .join(', ');
      statusBadge = `<span class="sd-badge terra">Requires ${esc(reqNames)}</span>`;
    } else if (progress > 0) {
      statusBadge = `<span class="sd-badge amber">In Progress (${progress}/${node.costRelics})</span>`;
      cardClass = 'amber';
    } else {
      statusBadge = `<span class="sd-badge">Available</span>`;
    }

    const progressBar =
      !unlocked && (progress > 0 || activeColony)
        ? `<div class="sd-bar-track" style="margin:6px 0;">
            <div class="sd-bar-fill" style="width:${pct}%;background:#88b7c4;"></div>
          </div>`
        : '';

    return `
      <div class="sd-card ${cardClass}">
        <div class="sd-between" style="align-items:flex-start;">
          <div class="sd-row" style="gap:6px;">
            <span class="sd-title">${esc(node.name)}</span>
            ${routeTag ? `<span class="sd-badge amber" style="font-size:9px;">⇄ ${esc(routeTag)}</span>` : ''}
          </div>
          ${statusBadge}
        </div>
        <div class="sd-sub" style="margin:5px 0 7px;">${esc(node.description)}</div>
        ${progressBar}
        <div class="sd-between">
          <div class="sd-row sd-mono" style="font-size:11px;gap:5px;color:#88b7c4;">
            ${getResourceIconSvg('relics', 13)}
            <span>${unlocked ? `${node.costRelics}/${node.costRelics}` : `${progress}/${node.costRelics}`} QRL</span>
          </div>
          <span class="sd-sub" style="font-size:11px;">
            ${
              unlocked
                ? `<span class="sd-mono" style="color:#7ea88e;">ACTIVE</span>`
                : activeColony
                  ? `Dock at ${esc(activeColony.name)} to fund`
                  : missingReqs.length > 0
                    ? 'Locked'
                    : 'Assign at Science Colony'
            }
          </span>
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const sciSig = state.planets
      .filter((p) => p.owner === 'player' && p.focus === 'science')
      .map((p) => `${p.id}:${p.scienceBranch ?? '-'}:${p.scienceTargetTechId ?? '-'}:${p.stockpile.relics ?? 0}`)
      .join('|');
    const progSig = Object.entries(state.techProgress ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    return `${this.activeBranch}:${Math.floor(player.cargo.relics ?? 0)}:${state.unlockedTechs.join(',')}:${progSig}:${sciSig}`;
  }

  private bindEvents(container: HTMLElement): void {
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

    container.querySelectorAll<HTMLElement>('[data-track-sci-colony]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planetId = btn.dataset.trackSciColony;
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
