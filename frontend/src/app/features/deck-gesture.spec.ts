import { Component, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DeckGesture, DeckSwipe } from './deck-gesture';

@Component({
  imports: [DeckGesture],
  template: '<div deckGesture (swiped)="swipe = $event" style="width: 200px"></div>',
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
      cancelable: true,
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
    pointer('pointerup', 31);
    expect(fixture.componentInstance.swipe).toBeUndefined();
    expect(String((animate.calls.first().args[0] as Keyframe[])[0]['transform'])).toContain('21px');
    animate.calls.reset();
    media.and.returnValue({ matches: true } as MediaQueryList);
    pointer('pointerdown', 10);
    pointer('pointerup', 130);
    expect(fixture.componentInstance.swipe?.direction).toBe('right');
    expect(animate).not.toHaveBeenCalled();
  });
});
