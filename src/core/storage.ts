import { STATE_VERSION } from './constants';
import type { GameState } from './types';

const SAVE_KEY = 'sundrift_save_v1';

export function saveGameState(state: GameState): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadGameState(): GameState | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GameState;
    if (!parsed || parsed.version !== STATE_VERSION || !parsed.players || !parsed.planets) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearGameState(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(SAVE_KEY);
  } catch {
    // ignore storage quota / private mode issues
  }
}

export function hasSavedGame(): boolean {
  return loadGameState() !== null;
}
