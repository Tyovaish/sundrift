import { getMaxSafeRing, TECH_TREE } from '../core/constants';
import type { GameState } from '../core/types';
import { getFactionIconSvg } from '../render/factionIcons';
import { getCampaignGuide } from '../sim/campaignGuide';
import type { LoFiAudio } from '../audio/LoFiAudio';

export interface SystemSheetCallbacks {
  onClose?: () => void;
  onSaveCampaign?: () => void;
  onNewCampaign?: () => void;
  onToggleAudio?: () => boolean;
  canInstallPwa?: () => boolean;
  onInstallPwa?: () => void;
  modeLabel?: string;
}

function esc(v: string | number): string {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}h ${String(m).padStart(2, '0')}m`
    : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export class SystemSheet {
  private root: HTMLElement | null = null;
  private lastStatsSig = '';
  private confirmNew = false;

  constructor(
    private readonly audio: LoFiAudio,
    private readonly callbacks: SystemSheetCallbacks,
  ) {}

  render(container: HTMLElement, state: GameState): void {
    if (this.root !== container || !container.querySelector('.sd-system-root')) {
      this.root = container;
      this.buildStatic(container);
      this.lastStatsSig = '';
    }
    this.updateStats(container, state);
  }

  destroy(): void {
    this.root = null;
    this.confirmNew = false;
    this.lastStatsSig = '';
  }

  private buildStatic(container: HTMLElement): void {
    const canInstall = this.callbacks.canInstallPwa?.() ?? false;
    const muted = this.audio.isMuted();
    container.innerHTML = `
      <div class="sd-stack sd-system-root">
        <div class="sd-card amber" id="sys-campaign"></div>

        <div class="sd-card">
          <div class="sd-between">
            <div>
              <div class="sd-title">Sound</div>
              <div class="sd-sub" id="sys-audio-sub">${muted ? 'Audio muted' : 'Lo-fi Rhodes & vinyl active'}</div>
            </div>
            <button type="button" id="sys-audio-toggle" class="sd-btn sm ${muted ? '' : 'sage'}">${muted ? '♪̸ Muted' : '♪ On'}</button>
          </div>
          <label class="sd-sys-row">Music
            <input type="range" class="sd-range" id="sys-music" min="0" max="100" value="${Math.round(this.audio.getMusicVolume() * 100)}" />
          </label>
          <label class="sd-sys-row">Effects
            <input type="range" class="sd-range" id="sys-sfx" min="0" max="100" value="${Math.round(this.audio.getSfxVolume() * 100)}" />
          </label>
          <label class="sd-sys-row">Vinyl crackle
            <input type="checkbox" id="sys-vinyl" ${this.audio.isVinylOn() ? 'checked' : ''} />
          </label>
        </div>

        <div class="sd-card">
          <div class="sd-title" style="margin-bottom:8px;">Campaign Controls</div>
          <div class="sd-stack" style="gap:8px;" id="sys-controls"></div>
          <div class="sd-sub" style="margin-top:8px;padding-top:8px;border-top:1px solid rgba(242,231,211,0.08);font-size:11px;">
            Controls: Drag / WASD Fly · Extend Stick / Shift Boost · Tap ship to target · M Map · I Ship · R Routes · E Dock
          </div>
        </div>
      </div>`;

    const ctrl = container.querySelector<HTMLElement>('#sys-controls')!;
    const renderControls = () => {
      ctrl.innerHTML = `
        <button type="button" id="sys-resume" class="sd-btn primary block">Resume Flight</button>
        <button type="button" id="sys-save" class="sd-btn sage block">Save Campaign</button>
        ${canInstall ? `<button type="button" id="sys-pwa" class="sd-btn block">Install SUNDRIFT (PWA)</button>` : ''}
        ${
          this.confirmNew
            ? `<div class="sd-card alert" style="padding:10px;">
                <div class="sd-sub" style="color:#ffd9cf;margin-bottom:8px;">Start a new campaign? Unsaved progress will be replaced.</div>
                <div class="sd-row">
                  <button type="button" id="sys-new-confirm" class="sd-btn danger sm" style="flex:1;">Confirm</button>
                  <button type="button" id="sys-new-cancel" class="sd-btn sm" style="flex:1;">Cancel</button>
                </div></div>`
            : `<button type="button" id="sys-new" class="sd-btn danger block">New Campaign</button>`
        }`;
      ctrl.querySelector('#sys-resume')?.addEventListener('click', () => this.callbacks.onClose?.());
      ctrl.querySelector('#sys-save')?.addEventListener('click', () => this.callbacks.onSaveCampaign?.());
      ctrl.querySelector('#sys-pwa')?.addEventListener('click', () => this.callbacks.onInstallPwa?.());
      ctrl.querySelector('#sys-new')?.addEventListener('click', () => { this.confirmNew = true; renderControls(); });
      ctrl.querySelector('#sys-new-cancel')?.addEventListener('click', () => { this.confirmNew = false; renderControls(); });
      ctrl.querySelector('#sys-new-confirm')?.addEventListener('click', () => { this.confirmNew = false; this.callbacks.onNewCampaign?.(); });
    };
    renderControls();

    container.querySelector('#sys-audio-toggle')?.addEventListener('click', () => {
      const enabled = this.callbacks.onToggleAudio?.() ?? !this.audio.isMuted();
      const btn = container.querySelector<HTMLElement>('#sys-audio-toggle');
      if (btn) {
        btn.textContent = enabled ? '♪ On' : '♪̸ Muted';
        btn.classList.toggle('sage', enabled);
      }
      const sub = container.querySelector('#sys-audio-sub');
      if (sub) sub.textContent = enabled ? 'Lo-fi Rhodes & vinyl active' : 'Audio muted';
    });
    container.querySelector<HTMLInputElement>('#sys-music')?.addEventListener('input', (e) => {
      this.audio.setMusicVolume(Number((e.target as HTMLInputElement).value) / 100);
    });
    container.querySelector<HTMLInputElement>('#sys-sfx')?.addEventListener('input', (e) => {
      this.audio.setSfxVolume(Number((e.target as HTMLInputElement).value) / 100);
    });
    container.querySelector<HTMLInputElement>('#sys-vinyl')?.addEventListener('change', (e) => {
      this.audio.setVinyl((e.target as HTMLInputElement).checked);
    });
  }

  private updateStats(container: HTMLElement, state: GameState): void {
    const player = state.players[state.localPlayerId];
    const host = container.querySelector<HTMLElement>('#sys-campaign');
    if (!player || !host) return;
    const guide = getCampaignGuide(state);
    const maxSafe = getMaxSafeRing(state.unlockedTechs);
    const owned = state.planets.filter((p) => p.owner === 'player').length;
    const routes = state.routes.filter((r) => r.ownerId === player.id).length;
    const sig = `${Math.floor(state.elapsed)}:${owned}:${routes}:${state.unlockedTechs.length}:${guide.nextDirective.id}:${maxSafe}`;
    if (sig === this.lastStatsSig) return;
    this.lastStatsSig = sig;
    const pf = state.playerFaction;
    const ringRows = guide.rings
      .map((r) => {
        const locked = r.ring > maxSafe;
        return `<div class="sd-between" style="font-size:12px;padding:3px 0;">
          <span>Ring ${r.ring}</span>
          <span class="sd-sub">${r.owned}/${r.total} owned · ${locked ? '🔒 needs drive' : r.complete ? '✓ united' : 'open'}</span>
        </div>`;
      })
      .join('');
    host.innerHTML = `
      <div class="sd-between" style="margin-bottom:10px;">
        <div class="sd-row" style="gap:10px;">
          ${getFactionIconSvg(pf.iconId, pf.color, 34)}
          <div>
            <div class="sd-section-hdr" style="margin:0;">Campaign Update</div>
            <div class="sd-title" style="font-size:15px;color:${esc(pf.color)};">${esc(pf.name)}</div>
          </div>
        </div>
        <span class="sd-badge amber">${esc(this.callbacks.modeLabel ?? 'Local Sector')}</span>
      </div>
      <div class="sd-sub" style="margin-bottom:6px;"><b>${esc(guide.actTitle)}</b></div>
      <div class="sd-sub" style="margin-bottom:8px;">Next: ${esc(guide.nextDirective.headline)}</div>
      <div style="margin-bottom:10px;">${ringRows}</div>
      <div class="sd-grid-2">
        <div class="sd-stat-box"><div class="sd-stat-k">Campaign Time</div><div class="sd-stat-v">${esc(formatDuration(state.elapsed))}</div></div>
        <div class="sd-stat-box"><div class="sd-stat-k">Worlds Owned</div><div class="sd-stat-v">${owned}/${state.planets.length}</div></div>
        <div class="sd-stat-box"><div class="sd-stat-k">Active Routes</div><div class="sd-stat-v">${routes}</div></div>
        <div class="sd-stat-box"><div class="sd-stat-k">Techs</div><div class="sd-stat-v">${state.unlockedTechs.length}/${TECH_TREE.length}</div></div>
        <div class="sd-stat-box"><div class="sd-stat-k">Credits Earned</div><div class="sd-stat-v">${Math.round(player.stats.creditsEarned)} CR</div></div>
        <div class="sd-stat-box"><div class="sd-stat-k">Enemies Defeated</div><div class="sd-stat-v">${player.stats.enemiesDestroyed}</div></div>
      </div>`;
  }
}
