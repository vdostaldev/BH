import type { OrbitControl } from '../core/orbit';

/** Movement up to here still counts as a tap, in CSS pixels. */
const SLOP = 8;
const TAP_MS = 350;
/** Fingers closer than this cannot be told apart well enough to measure a ratio. */
const MIN_SPREAD = 40;

export interface PointerSample {
  id: number;
  x: number;
  y: number;
  /** In ms, on the clock of the events. */
  time: number;
  /** The browser says that no other finger is down. */
  primary?: boolean;
}

/** Coordinates and movements in CSS pixels, times in ms. */
export interface TrackerCallbacks {
  /** The first finger is down. */
  grab(time: number): void;
  orbit(dx: number, dy: number, time: number): void;
  /** `ratio` is the new distance between two fingers over the old one. */
  pinch(ratio: number, time: number): void;
  /** The last finger is up. */
  release(time: number): void;
  /** The browser took the gesture away. Nothing should coast. */
  halt(): void;
  tap(x: number, y: number): void;
  twoFingerTap(): void;
  dragStart(x: number, y: number): void;
  dragMove(x: number, y: number): void;
  dragEnd(x: number, y: number): void;
  dragCancel(): void;
}

interface Finger {
  x: number;
  y: number;
  startX: number;
  startY: number;
}

/** Turns raw pointer positions into gestures. Knows nothing about the page. */
export class GestureTracker {
  private readonly fingers = new Map<number, Finger>();
  private startTime = 0;
  /** Most fingers down at once during this gesture. */
  private most = 0;
  /** Any finger went further than a tap allows. */
  private travelled = false;
  /** Movement is being passed on. Starts after SLOP, so nothing twitches. */
  private moving = false;
  private dragging = false;
  /** This gesture can no longer start a routed drag. */
  private spent = false;
  private lastX = 0;
  private lastY = 0;
  private lastSpread = 0;
  private route = false;

  constructor(private readonly on: TrackerCallbacks) {}

  get active(): boolean {
    return this.fingers.size > 0;
  }

  /** While true, one finger reports drag callbacks instead of orbiting. */
  get routed(): boolean {
    return this.route;
  }

  set routed(value: boolean) {
    if (value === this.route) return;
    this.cancelDrag();
    this.route = value;
    this.spent = this.active;
    this.moving = false;
    this.rebase();
  }

  down({ id, x, y, time, primary }: PointerSample): void {
    // The end of an older touch was never reported
    if (primary) this.cancelAll();
    if (!this.active) {
      this.startTime = time;
      this.most = 0;
      this.travelled = this.moving = this.spent = false;
      this.on.grab(time);
    }
    this.fingers.set(id, { x, y, startX: x, startY: y });
    this.most = Math.max(this.most, this.fingers.size);
    if (this.most > 1) {
      this.cancelDrag();
      this.spent = true;
    }
    this.rebase();
  }

  move({ id, x, y, time }: PointerSample): void {
    const finger = this.fingers.get(id);
    if (!finger) return;
    finger.x = x;
    finger.y = y;
    const far = Math.hypot(x - finger.startX, y - finger.startY) > SLOP;
    this.travelled ||= far;
    const [first, second] = this.fingers.values();
    if (finger !== first && finger !== second) return;

    if (!this.moving) {
      if (!far) return;
      this.moving = true;
      if (this.route && !second && !this.spent) {
        this.dragging = true;
        this.on.dragStart(finger.startX, finger.startY);
      }
      this.measure();
      if (!this.dragging) return;
    }
    if (this.dragging) {
      this.on.dragMove(x, y);
      return;
    }
    if (this.route && !second) return;

    const { lastX, lastY, lastSpread } = this;
    this.measure();
    if (second && this.lastSpread !== lastSpread) this.on.pinch(this.lastSpread / lastSpread, time);
    if (this.lastX !== lastX || this.lastY !== lastY) this.on.orbit(this.lastX - lastX, this.lastY - lastY, time);
  }

  up({ id, x, y, time }: PointerSample): void {
    const finger = this.fingers.get(id);
    if (!finger) return;
    this.fingers.delete(id);
    if (this.active) {
      this.moving = false;
      this.rebase();
      return;
    }
    if (this.dragging) {
      this.dragging = false;
      this.on.dragEnd(x, y);
    } else if (!this.travelled && time - this.startTime <= TAP_MS) {
      if (this.most === 1) this.on.tap(finger.startX, finger.startY);
      else if (this.most === 2) this.on.twoFingerTap();
    }
    this.on.release(time);
  }

  cancel(id: number): void {
    if (!this.fingers.delete(id)) return;
    this.travelled = true;
    this.cancelDrag();
    if (this.active) {
      this.moving = false;
      this.rebase();
    } else this.on.halt();
  }

  cancelAll(): void {
    for (const id of [...this.fingers.keys()]) this.cancel(id);
  }

  private cancelDrag(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.on.dragCancel();
  }

  /** The set of fingers changed: measure movement from where they are now. */
  private rebase(): void {
    for (const finger of this.fingers.values()) {
      finger.startX = finger.x;
      finger.startY = finger.y;
    }
    this.measure();
  }

  private measure(): void {
    const [a, b] = this.fingers.values();
    if (!a) return;
    this.lastX = b ? (a.x + b.x) / 2 : a.x;
    this.lastY = b ? (a.y + b.y) / 2 : a.y;
    this.lastSpread = b ? Math.max(MIN_SPREAD, Math.hypot(a.x - b.x, a.y - b.y)) : 0;
  }
}

/** How much closer one wheel event comes. Browsers report a trackpad pinch as a wheel with Ctrl. */
export function wheelRatio(deltaY: number, deltaMode: number, ctrlKey: boolean): number {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  const amount = -pixels * (ctrlKey ? 0.01 : 0.0015);
  return Math.exp(Math.min(0.4, Math.max(-0.4, amount)));
}

/** A place in the picture, from 0 to 1, measured from the top left corner. */
export interface ViewPoint {
  x: number;
  y: number;
}

/** Receives one-finger drags instead of the camera. */
export interface DragHandler {
  start(point: ViewPoint): void;
  move(point: ViewPoint): void;
  end(point: ViewPoint): void;
  cancel(): void;
}

/** Safari only: fires for a pinch on a trackpad, and together with touches. */
interface SafariGestureEvent extends UIEvent {
  scale: number;
}

/** Connects the tracker to the picture and keeps Safari's own gestures away from it. */
export class Gestures {
  /** Return true if the tap was used for something. */
  onTap: ((point: ViewPoint) => boolean) | null = null;
  onUnusedTap: () => void = () => {};
  /** Two fingers on the glass or the trackpad, or the right mouse button. */
  onTwoFingerTap: () => void = () => {};
  private drag: DragHandler | null = null;
  private readonly tracker: GestureTracker;

  constructor(
    private readonly surface: HTMLElement,
    private readonly camera: OrbitControl,
  ) {
    const routed = (send: (drag: DragHandler) => void) => {
      if (this.drag) send(this.drag);
    };
    this.tracker = new GestureTracker({
      grab: (time) => camera.grab(time),
      orbit: (dx, dy, time) => {
        const { width, height } = surface.getBoundingClientRect();
        const side = Math.max(1, Math.min(width, height));
        camera.drag(dx / side, dy / side, time);
      },
      pinch: (ratio, time) => camera.pinch(ratio, time),
      release: (time) => camera.release(time),
      halt: () => camera.halt(),
      tap: (x, y) => {
        if (!this.onTap?.(this.place(x, y))) this.onUnusedTap();
      },
      twoFingerTap: () => this.onTwoFingerTap(),
      dragStart: (x, y) => routed((d) => d.start(this.place(x, y))),
      dragMove: (x, y) => routed((d) => d.move(this.place(x, y))),
      dragEnd: (x, y) => routed((d) => d.end(this.place(x, y))),
      dragCancel: () => routed((d) => d.cancel()),
    });
    this.listen();
  }

  /** Sends one-finger drags to `handler`, or back to the camera with null. Pinching still zooms. */
  routeDrag(handler: DragHandler | null): void {
    // First, so that a drag in progress is cancelled at the old handler
    this.tracker.routed = false;
    this.drag = handler;
    this.tracker.routed = handler !== null;
  }

  private place(x: number, y: number): ViewPoint {
    const { left, top, width, height } = this.surface.getBoundingClientRect();
    return { x: (x - left) / Math.max(1, width), y: (y - top) / Math.max(1, height) };
  }

  private listen(): void {
    const { surface, tracker, camera } = this;
    const sample = (e: PointerEvent): PointerSample => ({
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      time: e.timeStamp,
      primary: e.isPrimary,
    });
    surface.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button === 2) this.onTwoFingerTap();
      if (e.button !== 0) return;
      try {
        surface.setPointerCapture(e.pointerId);
      } catch {
        // The finger is already gone again
      }
      tracker.down(sample(e));
    });
    surface.addEventListener('pointermove', (e) => tracker.move(sample(e)));
    surface.addEventListener('pointerup', (e) => tracker.up(sample(e)));
    surface.addEventListener('pointercancel', (e) => tracker.cancel(e.pointerId));
    // Comes after pointerup too, when the tracker has already forgotten the finger
    surface.addEventListener('lostpointercapture', (e) => tracker.cancel(e.pointerId));
    window.addEventListener('blur', () => tracker.cancelAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) tracker.cancelAll();
    });

    const active = { passive: false };
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
    // Keeps Safari from swiping back, selecting text and opening the magnifier
    surface.addEventListener('touchstart', (e) => e.preventDefault(), active);
    surface.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        camera.glide(wheelRatio(e.deltaY, e.deltaMode, e.ctrlKey));
      },
      active,
    );
    // No page zoom anywhere, also not from the panel
    document.addEventListener('wheel', (e) => e.ctrlKey && e.preventDefault(), active);

    let trackpad = false;
    let lastScale = 1;
    const onGesture = (type: string, handle: (e: SafariGestureEvent) => void) =>
      document.addEventListener(
        type,
        (e) => {
          e.preventDefault();
          handle(e as SafariGestureEvent);
        },
        active,
      );
    onGesture('gesturestart', (e) => {
      // Fingers on the glass are already handled by the tracker
      trackpad = e.target === surface && !tracker.active;
      lastScale = 1;
      if (trackpad) camera.grab(e.timeStamp);
    });
    onGesture('gesturechange', (e) => {
      if (!trackpad || !(e.scale > 0)) return;
      camera.pinch(e.scale / lastScale, e.timeStamp);
      lastScale = e.scale;
    });
    onGesture('gestureend', (e) => {
      if (trackpad) camera.release(e.timeStamp);
      trackpad = false;
    });
  }
}
