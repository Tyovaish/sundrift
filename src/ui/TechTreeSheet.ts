import { TECH_BRANCH_META, TECH_BRANCH_ORDER, TECH_TREE } from '../core/constants';
import type { GameState, Planet, PlayerShip, TechBranch, TechNodeDef } from '../core/types';
import type { IGameTransport } from '../net/transport';
import { getColonyFocusIconSvg } from '../render/colonyIcons';
import { getResourceIconSvg } from '../render/resourceIcons';
import { getActiveResearchPlanet, getTechProgress, hasTech } from '../sim/techTree';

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
 * Strictly read-only Total Tech Overview embedded inside the Command Hub.
 * Scheduling and funding research happens exclusively when docked at a Science colony.
 */
export class TechTreeSheet {
  private container: HTMLElement | null = null;
  private activeBranch: TechBranch = 'extraction';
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
    const activePlanet = getActiveResearchPlanet(state);
    const activeTechNode = state.activeResearchTechId
      ? TECH_TREE.find((t) => t.id === state.activeResearchTechId) ?? null
      : null;

    const nodes = TECH_TREE.filter((n) => n.branch === this.activeBranch);
    const tiers = Array.from(new Set(nodes.map((n) => n.tier))).sort((a, b) => a - b);

    const tierHtml = tiers
      .map((tier) => {
        const tierNodes = nodes.filter((n) => n.tier === tier);
        const cards = tierNodes
          .map((node) => this.renderTechNode(state, activePlanet, node))
          .join('');
        return `
          <div class="sd-section-hdr">Tier ${tier}</div>
          <div class="sd-stack">${cards}</div>
        `;
      })
      .join('');

    let activeBannerHtml = '';
    if (activeTechNode) {
      const prog = getTechProgress(state, activeTechNode.id);
      const pct = Math.min(100, Math.round((prog / Math.max(1, activeTechNode.costRelics)) * 100));
      const branchMeta = TECH_BRANCH_META[activeTechNode.branch];
      activeBannerHtml = `
        <div style="margin-top:9px;padding:8px 10px;border-radius:10px;background:rgba(16,19,29,0.78);border:1px solid ${esc(branchMeta.color)}66;">
          <div class="sd-between">
            <div style="min-width:0;">
              <div class="sd-row" style="gap:6px;">
                ${getColonyFocusIconSvg('science', 14)}
                <span class="sd-title" style="font-size:12.5px;">${esc(activeTechNode.name)}</span>
              </div>
              <div class="sd-sub" style="font-size:11px;margin-top:2px;">
                ${
                  activePlanet
                    ? `Actively researching at <strong>${esc(activePlanet.name)}</strong> · ${prog}/${activeTechNode.costRelics} QRL`
                    : `Scheduled · ${prog}/${activeTechNode.costRelics} QRL (dock at a Science colony to fund)`
                }
              </div>
            </div>
            ${
              activePlanet
                ? `<button type="button" class="sd-btn sm amber" data-track-sci-colony="${esc(activePlanet.id)}">Track</button>`
                : ''
            }
          </div>
          <div class="sd-bar-track" style="margin-top:6px;">
            <div class="sd-bar-fill" style="width:${pct}%;background:${esc(branchMeta.color)};"></div>
          </div>
        </div>
      `;
    } else if (scienceColonies.length > 0) {
      activeBannerHtml = `
        <div style="margin-top:8px;padding:8px 10px;border-radius:10px;background:rgba(16,19,29,0.72);border:1px dashed rgba(232,168,99,0.45);">
          <div class="sd-between">
            <div class="sd-sub" style="font-size:11.5px;">
              No technology currently scheduled. Dock at a Science colony to select the next research project.
            </div>
            <button type="button" class="sd-btn sm" data-track-sci-colony="${esc(scienceColonies[0].id)}">Track Lab</button>
          </div>
        </div>
      `;
    } else {
      activeBannerHtml = `
        <div class="sd-sub" style="margin-top:6px;">
          No Science colonies online yet. Colonize a world with the <strong>Science</strong> focus and dock there to schedule &amp; fund technologies one at a time.
        </div>
      `;
    }

    const sciListHtml =
      scienceColonies.length > 1
        ? `<div class="sd-row" style="gap:6px;margin-top:7px;">
            ${scienceColonies
              .map((p) => {
                const isActiveHost = activePlanet?.id === p.id;
                return `<button type="button" class="sd-btn sm ${isActiveHost ? 'amber' : ''}" data-track-sci-colony="${esc(p.id)}">
                  ${getColonyFocusIconSvg('science', 12)}
                  <span>${esc(p.name)}${isActiveHost ? ' ★' : ''}</span>
                </button>`;
              })
              .join('')}
          </div>`
        : '';

    const branchTabs = TECH_BRANCH_ORDER.map((branch) => {
      const meta = TECH_BRANCH_META[branch];
      const totalInBranch = TECH_TREE.filter((t) => t.branch === branch).length;
      const unlockedInBranch = TECH_TREE.filter(
        (t) => t.branch === branch && hasTech(state, t.id),
      ).length;
      return `
        <button type="button" class="sd-tab ${this.activeBranch === branch ? 'active' : ''}" data-tech-branch="${branch}" style="flex-direction:column;gap:1px;padding:5px 4px;font-size:10.5px;">
          <span>${esc(meta.short)}</span>
          <span class="sd-mono" style="font-size:9px;opacity:0.8;">${unlockedInBranch}/${totalInBranch}</span>
        </button>
      `;
    }).join('');

    const activeBranchMeta = TECH_BRANCH_META[this.activeBranch];

    container.innerHTML = `
      <div class="sd-stack">
        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Frontier Tech Tree (Overview)</div>
              <div class="sd-sub">Schedule &amp; fund one technology at a time from a Science colony dock.</div>
            </div>
            <div class="sd-row" style="gap:6px;flex-shrink:0;">
              <span class="sd-badge sage">${state.unlockedTechs.length}/${TECH_TREE.length}</span>
              <span class="sd-badge ice" style="gap:4px;">
                ${getResourceIconSvg('relics', 12)}
                <span>${Math.floor(player.cargo.relics ?? 0)}</span>
              </span>
            </div>
          </div>
          ${activeBannerHtml}
          ${sciListHtml}
        </div>

        <div class="sd-tabs" style="grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;">${branchTabs}</div>

        <div class="sd-sub" style="padding:0 2px;font-size:11.5px;color:${esc(activeBranchMeta.color)};">
          <strong>${esc(activeBranchMeta.name)}:</strong> ${esc(activeBranchMeta.desc)}
        </div>

        ${tierHtml}
      </div>
    `;

    container.scrollTop = prevScroll;
    this.bindEvents(container);
  }

  private renderTechNode(
    state: GameState,
    activePlanet: Planet | null,
    node: TechNodeDef,
  ): string {
    const unlocked = hasTech(state, node.id);
    const missingReqs = node.requires.filter((reqId) => !hasTech(state, reqId));
    const progress = getTechProgress(state, node.id);
    const isActive = state.activeResearchTechId === node.id;
    const pct = Math.min(100, Math.round((progress / Math.max(1, node.costRelics)) * 100));
    const routeTag = ROUTE_TECH_BADGE[node.id];

    let statusBadge = '';
    let cardClass = '';
    if (unlocked) {
      statusBadge = `<span class="sd-badge sage">Unlocked</span>`;
      cardClass = 'sage';
    } else if (isActive) {
      statusBadge = `<span class="sd-badge ice">Researching${activePlanet ? ` · ${esc(activePlanet.name)}` : ''}</span>`;
      cardClass = 'amber';
    } else if (missingReqs.length > 0) {
      const reqNames = missingReqs
        .map((id) => TECH_TREE.find((t) => t.id === id)?.name ?? id)
        .join(', ');
      statusBadge = `<span class="sd-badge terra">Requires ${esc(reqNames)}</span>`;
    } else {
      statusBadge = `<span class="sd-badge">Available</span>`;
    }

    const progressBar =
      !unlocked && (progress > 0 || isActive)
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
                : isActive
                  ? activePlanet
                    ? `Dock at ${esc(activePlanet.name)} to fund`
                    : 'Dock at Science Colony to fund'
                  : missingReqs.length > 0
                    ? 'Locked'
                    : 'Schedule at Science Colony'
            }
          </span>
        </div>
      </div>
    `;
  }

  private computeSignature(state: GameState, player: PlayerShip): string {
    const sciSig = state.planets
      .filter((p) => p.owner === 'player' && p.focus === 'science')
      .map((p) => `${p.id}:${p.stockpile.relics ?? 0}`)
      .join('|');
    const progSig = Object.entries(state.techProgress ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(',');
    return `${this.activeBranch}:${state.activeResearchTechId ?? '-'}:${state.activeResearchPlanetId ?? '-'}:${Math.floor(player.cargo.relics ?? 0)}:${state.unlockedTechs.join(',')}:${progSig}:${sciSig}`;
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
