import type { ShipInputState } from '../core/types';

export type InputShortcutAction =
  | 'probe'
  | 'extract'
  | 'deposit'
  | 'dock'
  | 'map'
  | 'ship'
  | 'routes'
  | 'tech'
  | 'events'
  | 'escape';

export interface InputControllerCallbacks {
  onTapWorld?: (clientX: number, clientY: number) => void;
  onShortcut?: (action: InputShortcutAction) => void;
  onFirstInteraction?: () => void;
}

const JOYSTICK_MAX_RADIUS = 46;
const JOYSTICK_DEADZONE = 5;
const TAP_MAX_DIST_PX = 14;
const TAP_MAX_DURATION_MS = 240;

const KEY_TO_SHORTCUT: Record<string, InputShortcutAction> = {
  KeyP: 'probe',
  KeyX: 'extract',
  KeyC: 'deposit',
  KeyE: 'dock',
  KeyM: 'map',
  KeyI: 'ship',
  KeyR: 'routes',
  KeyT: 'tech',
  KeyQ: 'events',
  Escape: 'escape',
};

const PREVENT_DEFAULT_CODES = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

export class InputController {
  private readonly canvasHost: HTMLElement;
  private readonly joystickRing: HTMLElement;
  private readonly joystickKnob: HTMLElement;
  private readonly boostBtn: HTMLElement;
  private readonly callbacks: InputControllerCallbacks;
  private readonly abortController = new AbortController();

  private activePointerId: number | null = null;
  private pointerStartX = 0;
  private pointerStartY = 0;
  private pointerDownTime = 0;
  private maxDragDist = 0;

  private joyX = 0;
  private joyY = 0;
  private pointerBoost = false;
  private boostPointerId: number | null = null;

  private readonly pressedKeys = new Set<string>();
  private firstInteracted = false;

  constructor(
    canvasHost: HTMLElement,
    joystickRing: HTMLElement,
    joystickKnob: HTMLElement,
    boostBtn: HTMLElement,
    callbacks: InputControllerCallbacks
  ) {
    this.canvasHost = canvasHost;
    this.joystickRing = joystickRing;
    this.joystickKnob = joystickKnob;
    this.boostBtn = boostBtn;
    this.callbacks = callbacks;

    this.bindEvents();
  }

  private notifyFirstInteraction(): void {
    if (this.firstInteracted) return;
    this.firstInteracted = true;
    this.callbacks.onFirstInteraction?.();
  }

  private bindEvents(): void {
    const { signal } = this.abortController;

    this.canvasHost.addEventListener('pointerdown', this.handleCanvasPointerDown, { signal });
    this.canvasHost.addEventListener('pointermove', this.handleCanvasPointerMove, { signal });
    this.canvasHost.addEventListener('pointerup', this.handleCanvasPointerEnd, { signal });
    this.canvasHost.addEventListener('pointercancel', this.handleCanvasPointerEnd, { signal });
    this.canvasHost.addEventListener('lostpointercapture', this.handleCanvasPointerLost, { signal });

    this.boostBtn.addEventListener('pointerdown', this.handleBoostPointerDown, { signal });
    this.boostBtn.addEventListener('pointerup', this.handleBoostPointerEnd, { signal });
    this.boostBtn.addEventListener('pointercancel', this.handleBoostPointerEnd, { signal });
    this.boostBtn.addEventListener('pointerleave', this.handleBoostPointerEnd, { signal });

    window.addEventListener('keydown', this.handleKeyDown, { signal });
    window.addEventListener('keyup', this.handleKeyUp, { signal });
    window.addEventListener('blur', this.handleWindowBlur, { signal });
  }

  private readonly handleCanvasPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.notifyFirstInteraction();

    if (this.activePointerId !== null) return;

    this.activePointerId = e.pointerId;
    this.pointerStartX = e.clientX;
    this.pointerStartY = e.clientY;
    this.pointerDownTime = performance.now();
    this.maxDragDist = 0;
    this.joyX = 0;
    this.joyY = 0;

    try {
      this.canvasHost.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }

    const parent = this.joystickRing.parentElement ?? this.canvasHost;
    const rect = parent.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    this.joystickRing.style.left = `${localX.toFixed(1)}px`;
    this.joystickRing.style.top = `${localY.toFixed(1)}px`;
    this.joystickRing.classList.remove('hidden');
    this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0)';
  };

  private readonly handleCanvasPointerMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;

    const dx = e.clientX - this.pointerStartX;
    const dy = e.clientY - this.pointerStartY;
    const dist = Math.hypot(dx, dy);

    if (dist > this.maxDragDist) {
      this.maxDragDist = dist;
    }

    const clamped = Math.min(dist, JOYSTICK_MAX_RADIUS);
    const knobX = dist > 0 ? (dx / dist) * clamped : 0;
    const knobY = dist > 0 ? (dy / dist) * clamped : 0;
    this.joystickKnob.style.transform = `translate3d(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px, 0)`;

    if (dist <= JOYSTICK_DEADZONE) {
      this.joyX = 0;
      this.joyY = 0;
      return;
    }

    const magnitude = Math.min(1, (dist - JOYSTICK_DEADZONE) / (JOYSTICK_MAX_RADIUS - JOYSTICK_DEADZONE));
    this.joyX = (dx / dist) * magnitude;
    // Invert screen dy so upward swipe maps to +Y in Three.js world space
    this.joyY = -(dy / dist) * magnitude;
  };

  private readonly handleCanvasPointerEnd = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;

    const elapsed = performance.now() - this.pointerDownTime;
    const isTap =
      e.type === 'pointerup' &&
      this.maxDragDist < TAP_MAX_DIST_PX &&
      elapsed < TAP_MAX_DURATION_MS;

    try {
      if (this.canvasHost.hasPointerCapture(e.pointerId)) {
        this.canvasHost.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }

    this.clearJoystick();

    if (isTap) {
      this.callbacks.onTapWorld?.(e.clientX, e.clientY);
    }
  };

  private readonly handleCanvasPointerLost = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointerId) return;
    this.clearJoystick();
  };

  private clearJoystick(): void {
    this.activePointerId = null;
    this.joyX = 0;
    this.joyY = 0;
    this.maxDragDist = 0;
    this.joystickRing.classList.add('hidden');
    this.joystickKnob.style.transform = 'translate3d(0px, 0px, 0)';
  }

  private readonly handleBoostPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    this.notifyFirstInteraction();

    this.boostPointerId = e.pointerId;
    this.pointerBoost = true;
    this.boostBtn.classList.add('active');
  };

  private readonly handleBoostPointerEnd = (e: PointerEvent): void => {
    if (this.boostPointerId !== null && e.pointerId !== this.boostPointerId) return;
    this.boostPointerId = null;
    this.pointerBoost = false;
    this.boostBtn.classList.remove('active');
  };

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target.isContentEditable
    );
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    this.notifyFirstInteraction();

    if (this.isTypingTarget(e.target)) {
      if (e.key === 'Escape') {
        this.callbacks.onShortcut?.('escape');
      }
      return;
    }

    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault();
    }

    this.pressedKeys.add(e.code);

    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const action = KEY_TO_SHORTCUT[e.code];
      if (action) {
        this.callbacks.onShortcut?.(action);
      }
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.pressedKeys.delete(e.code);
  };

  private readonly handleWindowBlur = (): void => {
    this.reset();
  };

  getInput(focusEnemyId: string | null): ShipInputState {
    let keyX = 0;
    let keyY = 0;

    if (this.pressedKeys.has('KeyA') || this.pressedKeys.has('ArrowLeft')) keyX -= 1;
    if (this.pressedKeys.has('KeyD') || this.pressedKeys.has('ArrowRight')) keyX += 1;
    if (this.pressedKeys.has('KeyW') || this.pressedKeys.has('ArrowUp')) keyY += 1;
    if (this.pressedKeys.has('KeyS') || this.pressedKeys.has('ArrowDown')) keyY -= 1;

    const keyMag = Math.hypot(keyX, keyY);
    if (keyMag > 1) {
      keyX /= keyMag;
      keyY /= keyMag;
    }

    let moveX = this.joyX + keyX;
    let moveY = this.joyY + keyY;
    const totalMag = Math.hypot(moveX, moveY);
    if (totalMag > 1) {
      moveX /= totalMag;
      moveY /= totalMag;
    }

    const keyboardBoost =
      this.pressedKeys.has('ShiftLeft') ||
      this.pressedKeys.has('ShiftRight') ||
      this.pressedKeys.has('Space');

    return {
      moveX,
      moveY,
      boost: this.pointerBoost || keyboardBoost,
      focusEnemyId,
    };
  }

  reset(): void {
    this.pressedKeys.clear();
    this.pointerBoost = false;
    this.boostPointerId = null;
    this.boostBtn.classList.remove('active');
    this.clearJoystick();
  }

  dispose(): void {
    this.reset();
    this.abortController.abort();
  }
}
