import { Directive, ElementRef, OnDestroy, inject, input, output, signal } from '@angular/core';

export const DECK_ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
export type Direction = (typeof DECK_ARROWS)[keyof typeof DECK_ARROWS];

@Directive({
  selector: '[deckGesture]',
  exportAs: 'deckGesture',
  host: {
    '[class.dragging]': 'dragging()',
    '[class.leaving]': 'leaving()',
    '[style.--drag-x]': 'drag().x + "px"',
    '[style.--drag-y]': 'drag().y + "px"',
    '[style.--tilt]': 'drag().x / 18 + "deg"',
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'finish($event)',
    '(pointercancel)': 'cancelPointer($event)',
    '(lostpointercapture)': 'cancelPointer($event)',
  },
})
export class DeckGesture implements OnDestroy {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private pointer: { x: number; y: number; id: number; threshold: number } | null = null;
  private animation: Animation | null = null;
  private destroyed = false;
  readonly locked = input(false);
  readonly swiped = output<Direction>();
  readonly direction = signal<Direction | null>(null);
  readonly drag = signal({ x: 0, y: 0 });
  readonly dragging = signal(false);
  readonly leaving = signal(false);

  start(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || this.locked() || this.leaving()) return;
    this.element.setPointerCapture(event.pointerId);
    this.pointer = {
      x: event.clientX, y: event.clientY, id: event.pointerId,
      threshold: Math.max(44, Math.min(86, this.element.clientWidth * .36)),
    };
    this.dragging.set(true);
  }

  move(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    const x = event.clientX - pointer.x;
    const y = event.clientY - pointer.y;
    this.drag.set({ x, y });
    this.direction.set(directionForDrag(x, y, pointer.threshold));
  }

  async finish(event: PointerEvent) {
    if (this.pointer?.id !== event.pointerId) return;
    this.move(event);
    const direction = this.direction();
    const { x, y } = this.drag();
    this.pointer = null;
    this.dragging.set(false);
    if (!direction || this.locked()) {
      this.reset();
      return;
    }
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && typeof this.element.animate === 'function') {
      this.leaving.set(true);
      const travel = Math.max(240, this.element.clientWidth * 1.8);
      const horizontal = direction === 'left' ? -travel : direction === 'right' ? travel : x;
      const vertical = direction === 'up' ? -travel : direction === 'down' ? travel : y;
      this.animation = this.element.animate([
        { transform: getComputedStyle(this.element).transform, opacity: 1 },
        { transform: `translate(${horizontal}px, ${vertical}px) rotate(${horizontal / 20}deg)`, opacity: 0 },
      ], { duration: 185, easing: 'cubic-bezier(.2,.65,.35,1)', fill: 'forwards' });
      await this.animation.finished.catch(() => undefined);
    }
    const cancelled = this.destroyed || this.locked();
    this.reset();
    if (!cancelled) this.swiped.emit(direction);
  }

  cancelPointer(event: PointerEvent) {
    if (this.pointer?.id === event.pointerId) this.reset();
  }

  reset() {
    this.animation?.cancel();
    this.animation = null;
    this.pointer = null;
    this.leaving.set(false);
    this.dragging.set(false);
    this.drag.set({ x: 0, y: 0 });
    this.direction.set(null);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.animation?.cancel();
  }
}

function directionForDrag(x: number, y: number, threshold: number): Direction | null {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  if (horizontal >= threshold && horizontal > vertical * 1.15) return x < 0 ? 'left' : 'right';
  if (vertical >= threshold && vertical > horizontal * 1.15) return y < 0 ? 'up' : 'down';
  return null;
}
