import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
  });

  it('opens on quick logging and discovery with an empty local library', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
    await Promise.resolve();
    http.expectOne('/api/showing?region=US&page=1').flush({ items: [], next_page: null });
    http.expectOne('/api/providers?region=US').flush([]);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Log a title.');
    expect(compiled.querySelector('#showing-title')?.textContent).toContain('Now showing.');
    http.verify();
  });

  it('marks a deck title watched via ArrowDown, leaves search alone, and restores the card on undo', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const title = {
      id: 1, type: 'movie', name: 'First feature', original: '', year: '2000',
      poster: null, backdrop: null, overview: '',
    };
    const next = { ...title, id: 2, name: 'Next feature' };
    const empty = { entries: [], excluded: [], undo: null };
    http.expectOne('/api/state').flush(empty);
    await Promise.resolve();
    http.expectOne('/api/showing?region=US&page=1').flush({
      items: [{ title, reason: 'Trending' }, { title: next, reason: 'Trending' }], next_page: null,
    });
    http.expectOne('/api/providers?region=US').flush([]);
    await fixture.whenStable();
    const page = fixture.nativeElement as HTMLElement;
    const button = page.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowDown"]');
    expect(button?.textContent).toContain('Already watched');

    const down = () => new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    page.querySelector('input[type=search]')!.dispatchEvent(down());
    http.expectNone('/api/actions');
    window.dispatchEvent(down());
    const action = http.expectOne('/api/actions');
    expect(action.request.body).toEqual({ title, choice: 'watched' });
    action.flush({
      entries: [{ title, status: 'watched', loved: false, tonight: false }],
      excluded: ['movie:1'], undo: 'undo-watched',
    });
    await fixture.whenStable();
    expect(page.querySelector('.feature h3')?.textContent).toBe(next.name);
    page.querySelector<HTMLButtonElement>('.feedback button')!.click();
    const undo = http.expectOne('/api/undo');
    expect(undo.request.body).toEqual({ token: 'undo-watched' });
    undo.flush(empty);
    await fixture.whenStable();
    expect(page.querySelector('.feature h3')?.textContent).toBe(title.name);
    http.verify();
  });
});
