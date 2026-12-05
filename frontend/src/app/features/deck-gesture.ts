import { Directive, ElementRef, OnDestroy, effect, inject, input, output, signal } from '@angular/core';
import { Direction, SwipeIntent, swipeIntent } from './swipe-intent';

export const DECK_ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
export type { Direction } from './swipe-intent';

export interface DeckSwipe {
  direction: Direction;
  exit: Promise<void>;
  recover(): void;
}

interface Pose { x: number; y: number; tilt: number }
const REST: Pose = { x: 0, y: 0, tilt: 0 };

@Directive({ selector: '[deckGesture]', exportAs: 'deckGesture' })
export class DeckGesture implements OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private pointer: { x: number; y: number; id: number; threshold: number; started: number;
    moved: number; mouse: boolean; target: HTMLElement } | null = null;
  private intent: SwipeIntent = { axis: null, direction: null };
  private pose = REST;
  private frame: number | null = null;
  private animation: Animation | null = null;
  private reducedMotion = false;
  private destroyed = false;
  readonly locked = input(false);
  readonly hitArea = input<HTMLElement>();
  readonly swiped = output<DeckSwipe>();
  readonly direction = signal<Direction | null>(null);
  readonly leaving = signal(false);

  constructor() {
    // Pointer moves are not UI state changes. Keep the high-frequency path out
    // of Angular and paint only the latest position before each browser frame.
    effect(onCleanup => {
      const area = this.hitArea() ?? this.element;
      const listeners = new AbortController();
      const on = { signal: listeners.signal };
      area.addEventListener('pointerdown', this.start, on);
      window.addEventListener('pointermove', this.move, { ...on, passive: true });
      window.addEventListener('pointerup', this.finish, on);
      area.addEventListener('pointercancel', this.cancelPointer, on);
      area.addEventListener('lostpointercapture', this.lostCapture, on);
      window.addEventListener('blur', this.blur, on);
      onCleanup(() => listeners.abort());
    });
  }

  private start = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || this.pointer || this.locked() || this.leaving()) return;
    if (!(event.target instanceof Element) ||
        event.target.closest('a, button, input, select, textarea, summary, dialog, [contenteditable], [tabindex], [data-no-swipe]')) return;
    event.preventDefault();
    const width = this.element.clientWidth;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pose = this.animation ? this.renderedPose() : REST;
    this.reset();
    this.pose = pose;
    this.paint();
    const area = event.currentTarget as HTMLElement;
    area.setPointerCapture(event.pointerId);
    this.element.classList.add('dragging');
    this.pointer = {
      x: event.clientX - pose.x, y: event.clientY - pose.y, id: event.pointerId,
      threshold: Math.max(28, Math.min(52, width * .23)),
      started: event.timeStamp, moved: event.timeStamp, mouse: event.pointerType === 'mouse', target: area,
    };
  };

  private capture(event: PointerEvent, pointer: { x: number; y: number }) {
    const x = event.clientX - pointer.x;
    const y = event.clientY - pointer.y;
    this.pose = { x, y, tilt: this.reducedMotion ? 0 : Math.max(-14, Math.min(14, x / 18)) };
  }

  private move = (event: PointerEvent) => {
    const pointer = this.pointer;
    if (pointer?.id !== event.pointerId) return;
    if (event.isTrusted && pointer.mouse && !(event.buttons & 1)) {
      this.release();
      return;
    }
    this.capture(event, pointer);
    pointer.moved = event.timeStamp;
    this.intent = swipeIntent(this.pose.x, this.pose.y, pointer.moved - pointer.started, pointer.threshold, this.intent.axis);
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      const pointer = this.pointer;
      if (!pointer) return;
      this.paint();
      this.direction.set(this.intent.direction);
    });
  };

  private finish = (event: PointerEvent) => {
    const pointer = this.pointer;
    if (pointer?.id !== event.pointerId) return;
    const prior = this.pose;
    this.capture(event, pointer);
    if (prior.x !== this.pose.x || prior.y !== this.pose.y) pointer.moved = event.timeStamp;
    this.release();
  };

  private release() {
    const pointer = this.pointer;
    if (!pointer) return;
    this.endPointer();
    // The final pointer position can arrive before its scheduled paint.
    this.paint();
    // A stationary hold doesn't change the stamp: release uses the same last
    // movement and axis as the painted preview.
    const direction = swipeIntent(
      this.pose.x, this.pose.y, pointer.moved - pointer.started, pointer.threshold, this.intent.axis,
    ).direction;
    if (!direction || this.locked()) {
      this.springBack(this.pose);
      return;
    }

    this.direction.set(direction);
    this.leaving.set(true);
    this.element.classList.add('leaving');
    const { x, y, tilt } = this.pose;
    const travel = Math.max(260, this.element.clientWidth * 1.8);
    const exit = this.animate([
      { transform: transform(this.pose), opacity: 1 },
      { transform: transform({
        x: direction === 'left' ? Math.min(x - 100, -travel) : direction === 'right' ? Math.max(x + 100, travel) : x,
        y: direction === 'up' ? Math.min(y - 100, -travel) : direction === 'down' ? Math.max(y + 100, travel) : y,
        tilt: tilt * 1.25,
      }), opacity: 0 },
    ], { duration: 175, easing: 'cubic-bezier(.25,.6,.44,1)', fill: 'forwards' });
    if (!this.animation) this.element.style.removeProperty('transform');
    // Save immediately, and hold the final exit pose until the card is replaced.
    this.swiped.emit({
      direction, exit,
      recover: () => {
        if (!this.destroyed && this.leaving()) this.springBack(this.renderedPose(), getComputedStyle(this.element).opacity);
      },
    });
  }

  private cancelPointer = (event: PointerEvent) => {
    if (this.pointer?.id === event.pointerId) this.springBack(this.pose);
  };

  private lostCapture = (event: PointerEvent) => {
    if (this.pointer?.id !== event.pointerId) return;
    // Window events can still complete the gesture after a capture transfer.
    if (!this.pointer.mouse) this.springBack(this.pose);
  };

  private blur = () => {
    if (this.pointer?.mouse && this.intent.direction) this.release();
    else if (this.pointer) this.springBack(this.pose);
  };

  private paint() {
    this.element.style.transform = transform(this.pose);
  }

  private renderedPose(): Pose {
    const current = getComputedStyle(this.element).transform;
    const matrix = new DOMMatrixReadOnly(current === 'none' ? undefined : current);
    return { x: matrix.m41, y: matrix.m42, tilt: Math.atan2(matrix.m12, matrix.m11) * 180 / Math.PI };
  }

  private animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
    if (this.reducedMotion || typeof this.element.animate !== 'function') return Promise.resolve();
    this.animation = this.element.animate(frames, options);
    return this.animation.finished.then(() => undefined, () => undefined);
  }

  private springBack(pose: Pose, opacity = '1') {
    this.reset();
    if (pose === REST && opacity === '1') return;
    const finished = this.animate([
      { transform: transform(pose), opacity },
      { transform: transform({ x: pose.x * -.055, y: pose.y * -.055, tilt: pose.tilt * -.08 }), opacity: 1, offset: .82 },
      { transform: transform(REST), opacity: 1 },
    ], { duration: 215, easing: 'cubic-bezier(.18,.72,.35,1)' });
    const returnAnimation = this.animation;
    void finished.then(() => { if (this.animation === returnAnimation) this.animation = null; });
  }

  private endPointer() {
    const pointer = this.pointer;
    this.pointer = null;
    if (pointer && pointer.target.hasPointerCapture(pointer.id)) pointer.target.releasePointerCapture(pointer.id);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.element.classList.remove('dragging');
  }

  reset() {
    this.endPointer();
    this.animation?.cancel();
    this.animation = null;
    this.pose = REST;
    this.intent = { axis: null, direction: null };
    this.element.style.removeProperty('transform');
    this.element.classList.remove('leaving');
    this.leaving.set(false);
    this.direction.set(null);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.endPointer();
    this.animation?.cancel();
  }
}

function transform({ x, y, tilt }: Pose) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg)`;
}
