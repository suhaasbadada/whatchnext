import { Directive, ElementRef, OnDestroy, inject, input, output, signal } from '@angular/core';

export const DECK_ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
export type Direction = (typeof DECK_ARROWS)[keyof typeof DECK_ARROWS];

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
  private readonly listeners = new AbortController();
  private pointer: { x: number; y: number; id: number; threshold: number } | null = null;
  private pose = REST;
  private frame: number | null = null;
  private animation: Animation | null = null;
  private reducedMotion = false;
  private destroyed = false;
  readonly locked = input(false);
  readonly swiped = output<DeckSwipe>();
  readonly direction = signal<Direction | null>(null);
  readonly leaving = signal(false);

  constructor() {
    // Pointer moves are not UI state changes. Keep the high-frequency path out
    // of Angular and paint only the latest position before each browser frame.
    const on = { signal: this.listeners.signal };
    this.element.addEventListener('pointerdown', this.start, on);
    this.element.addEventListener('pointermove', this.move, { ...on, passive: true });
    this.element.addEventListener('pointerup', this.finish, on);
    this.element.addEventListener('pointercancel', this.cancelPointer, on);
    this.element.addEventListener('lostpointercapture', this.cancelPointer, on);
  }

  private start = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || this.pointer || this.locked() || this.leaving()) return;
    event.preventDefault();
    const width = this.element.clientWidth;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pose = this.animation ? this.renderedPose() : REST;
    this.reset();
    this.pose = pose;
    this.paint();
    this.element.setPointerCapture(event.pointerId);
    this.element.classList.add('dragging');
    this.pointer = {
      x: event.clientX - pose.x, y: event.clientY - pose.y, id: event.pointerId,
      threshold: Math.max(44, Math.min(86, width * .36)),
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
    this.capture(event, pointer);
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      const pointer = this.pointer;
      if (!pointer) return;
      this.paint();
      this.direction.set(directionForDrag(this.pose.x, this.pose.y, pointer.threshold));
    });
  };

  private finish = (event: PointerEvent) => {
    const pointer = this.pointer;
    if (pointer?.id !== event.pointerId) return;
    this.capture(event, pointer);
    this.endPointer();
    // The final pointer position can arrive before its scheduled paint.
    this.paint();
    const direction = directionForDrag(this.pose.x, this.pose.y, pointer.threshold);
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
  };

  private cancelPointer = (event: PointerEvent) => {
    if (this.pointer?.id === event.pointerId) this.springBack(this.pose);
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
    if (pointer && this.element.hasPointerCapture(pointer.id)) this.element.releasePointerCapture(pointer.id);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.element.classList.remove('dragging');
  }

  reset() {
    this.endPointer();
    this.animation?.cancel();
    this.animation = null;
    this.pose = REST;
    this.element.style.removeProperty('transform');
    this.element.classList.remove('leaving');
    this.leaving.set(false);
    this.direction.set(null);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.listeners.abort();
    this.endPointer();
    this.animation?.cancel();
  }
}

function transform({ x, y, tilt }: Pose) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${tilt}deg)`;
}

function directionForDrag(x: number, y: number, threshold: number): Direction | null {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  if (horizontal >= threshold && horizontal > vertical * 1.15) return x < 0 ? 'left' : 'right';
  if (vertical >= threshold && vertical > horizontal * 1.15) return y < 0 ? 'up' : 'down';
  return null;
}
