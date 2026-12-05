import { Component, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { StatusControl, StatusOption } from './status-control';

type Shelf = 'later' | 'now' | 'done';
const OPTIONS: StatusOption<Shelf>[] = [
  { value: 'later', label: 'Want to read', short: 'Later', icon: 'bookmark' },
  { value: 'now', label: 'Reading', icon: 'book' },
  { value: 'done', label: 'Read', icon: 'check' },
];

@Component({
  imports: [StatusControl],
  template: `<app-status-control label="Shelf" [options]="options" [value]="value()" [pending]="pending()"
    [disabled]="disabled()" (changed)="chosen.push($event)" />`,
})
class Host {
  readonly options = OPTIONS;
  readonly value = signal<Shelf | null>('now');
  readonly pending = signal<Shelf | null>(null);
  readonly disabled = signal(false);
  readonly chosen: Shelf[] = [];
}

describe('StatusControl', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] }));

  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.autoDetectChanges();
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    const segment = (value: Shelf) => element.querySelector<HTMLButtonElement>(`.segment[data-status="${value}"]`)!;
    const key = (target: HTMLElement, name: string) => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return { fixture, host: fixture.componentInstance, element, segment, key };
  }

  it('presses exactly the persisted value and exposes a single tab stop', () => {
    const { element, segment } = render();
    expect(element.querySelector('.segmented')?.getAttribute('role')).toBe('group');
    expect(element.querySelector('.segmented')?.getAttribute('aria-label')).toBe('Shelf');
    expect(OPTIONS.map(o => segment(o.value).getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    expect(OPTIONS.map(o => segment(o.value).tabIndex)).toEqual([-1, 0, -1]);
    expect(segment('later').getAttribute('aria-label')).toBe('Want to read');
    expect(segment('later').textContent?.trim()).toBe('Later');
    expect(segment('now').hasAttribute('aria-label')).toBeFalse();
    element.remove();
  });

  it('never invents a selection when no value is stored', async () => {
    const { fixture, host, element, segment } = render();
    host.value.set(null);
    await fixture.whenStable();
    expect(element.querySelectorAll('.segment[aria-pressed="true"]').length).toBe(0);
    expect(segment('later').tabIndex).toBe(0);
    element.remove();
  });

  it('moves focus with arrows, Home and End and commits only on activation', () => {
    const { host, element, segment, key } = render();
    segment('now').focus();
    expect(key(segment('now'), 'ArrowRight')).toBeTrue();
    expect(document.activeElement).toBe(segment('done'));
    key(segment('done'), 'ArrowRight');
    expect(document.activeElement).toBe(segment('later'));
    key(segment('later'), 'ArrowLeft');
    expect(document.activeElement).toBe(segment('done'));
    key(segment('done'), 'Home');
    expect(document.activeElement).toBe(segment('later'));
    key(segment('later'), 'End');
    expect(document.activeElement).toBe(segment('done'));
    expect(key(segment('done'), 'Tab')).toBeFalse();
    expect(host.chosen).toEqual([]);
    segment('done').click();
    segment('now').click();
    expect(host.chosen).toEqual(['done']);
    element.remove();
  });

  it('ignores activation while disabled or pending and keeps the persisted value pressed', async () => {
    const { fixture, host, element, segment } = render();
    host.pending.set('done');
    await fixture.whenStable();
    expect(segment('done').classList).toContain('pending');
    expect(segment('done').getAttribute('aria-pressed')).toBe('false');
    expect(segment('now').getAttribute('aria-pressed')).toBe('true');
    expect(element.querySelector('.segmented')?.getAttribute('aria-busy')).toBe('true');
    segment('later').click();
    host.pending.set(null);
    host.disabled.set(true);
    await fixture.whenStable();
    expect(segment('later').getAttribute('aria-disabled')).toBe('true');
    expect(segment('later').disabled).toBeFalse();
    segment('later').click();
    expect(host.chosen).toEqual([]);
    element.remove();
  });
});
