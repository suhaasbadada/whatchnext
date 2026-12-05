import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DeckGesture, DeckSwipe } from './deck-gesture';
import { swipeIntent } from './swipe-intent';

@Component({
  imports: [DeckGesture],
  template: '<div deckGesture (swiped)="swipe = $event" style="width: 200px"><button>Details</button></div>',
})
class TestDeck {
  swipe?: DeckSwipe;
}

describe('DeckGesture', () => {
  function createDeck() {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const fixture = TestBed.createComponent(TestDeck);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('[deckGesture]') as HTMLElement;
    spyOn(card, 'setPointerCapture');
    const pointer = (type: string, x: number, y = 10) => card.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, clientX: x, clientY: y,
      cancelable: true, bubbles: true,
    }));
    return { fixture, card, pointer };
  }

  it('coalesces mouse moves into one frame with the latest coordinates', () => {
    const { card, pointer } = createDeck();
    const callbacks: FrameRequestCallback[] = [];
    spyOn(window, 'requestAnimationFrame').and.callFake(callback => callbacks.push(callback));
    pointer('pointerdown', 10);
    const original = card.style.transform;
    for (let x = 11; x <= 42; x++) pointer('pointermove', x);
    expect(callbacks.length).toBe(1);
    expect(card.style.transform).toBe(original);
    callbacks[0](16);
    expect(card.style.transform).toContain('translate3d(32px, 0px, 0px)');
  });

  it('starts the swipe immediately and holds the outgoing card until recovery or replacement', async () => {
    const { fixture, card, pointer } = createDeck();
    spyOn(window, 'matchMedia').and.returnValue({ matches: false } as MediaQueryList);
    let finishExit!: () => void;
    const finished = new Promise<void>(resolve => { finishExit = resolve; });
    const cancel = jasmine.createSpy('cancel');
    const animate = spyOn(card, 'animate').and.returnValue({ finished, cancel } as unknown as Animation);
    pointer('pointerdown', 10);
    pointer('pointermove', 100);
    pointer('pointerup', 106);
    const swipe = fixture.componentInstance.swipe!;
    expect(swipe.direction).toBe('right');
    expect(card.classList.contains('leaving')).toBeTrue();
    expect(String((animate.calls.first().args[0] as Keyframe[])[0]['transform'])).toContain('96px');
    finishExit();
    await swipe.exit;
    expect(cancel).not.toHaveBeenCalled();
    expect(card.classList.contains('leaving')).toBeTrue();
    swipe.recover();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(card.classList.contains('leaving')).toBeFalse();
  });

  it('springs back below threshold without triggering an action, and skips animation for reduced motion', () => {
    const { fixture, card, pointer } = createDeck();
    const media = spyOn(window, 'matchMedia').and.returnValue({ matches: false } as MediaQueryList);
    const animate = spyOn(card, 'animate').and.callThrough();
    pointer('pointerdown', 10);
    pointer('pointerup', 24);
    expect(fixture.componentInstance.swipe).toBeUndefined();
    expect(String((animate.calls.first().args[0] as Keyframe[])[0]['transform'])).toContain('14px');
    animate.calls.reset();
    media.and.returnValue({ matches: true } as MediaQueryList);
    pointer('pointerdown', 10);
    pointer('pointerup', 130);
    expect(fixture.componentInstance.swipe?.direction).toBe('right');
    expect(animate).not.toHaveBeenCalled();
  });

  it('commits at most once when release is delivered through the window', () => {
    const { fixture, pointer } = createDeck();
    spyOn(window, 'matchMedia').and.returnValue({ matches: true } as MediaQueryList);
    pointer('pointerdown', 130);
    const release = () => window.dispatchEvent(new PointerEvent('pointerup', {
      pointerId: 1, pointerType: 'mouse', clientX: -90, clientY: 15,
    }));
    release();
    const swipe = fixture.componentInstance.swipe;
    expect(swipe?.direction).toBe('left');
    release();
    expect(fixture.componentInstance.swipe).toBe(swipe);
  });

  it('does not capture pointer events from an interaction control', () => {
    const { fixture, card } = createDeck();
    card.querySelector('button')!.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 1, isPrimary: true, button: 0, bubbles: true, cancelable: true,
    }));
    expect(card.setPointerCapture).not.toHaveBeenCalled();
    expect(fixture.componentInstance.swipe).toBeUndefined();
  });
});

describe('swipe intent', () => {
  it('accepts quick flicks and long imperfect drags on all four signs', () => {
    for (const [x, y, direction] of [[-22, 4, 'left'], [22, -4, 'right'], [5, -23, 'up'], [-5, 23, 'down']] as const) {
      expect(swipeIntent(x, y, 42, 52, null).direction).toBe(direction);
      expect(swipeIntent(x, y, 400, 52, null).direction).toBeNull();
    }
    expect(swipeIntent(-88, 86, 500, 52, null).direction).toBe('left');
    expect(swipeIntent(94, 95, 500, 52, null).direction).toBe('down');
    expect(swipeIntent(58, -61, 500, 52, 'x').direction).toBe('right');
    expect(swipeIntent(22, -75, 500, 52, 'x').direction).toBe('up');
    expect(swipeIntent(62, 5, 500, 52, 'x').direction).toBe('right');
    expect(swipeIntent(-62, 5, 500, 52, 'x').direction).toBe('left');
    expect(swipeIntent(7, 8, 10, 28, 'x')).toEqual({ axis: null, direction: null });
  });
});
