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
    fixture.detectChanges();
    http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
    await Promise.resolve();
    fixture.detectChanges();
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
    fixture.detectChanges();
    const title = {
      id: 1, type: 'movie', name: 'First feature', original: '', year: '2000',
      poster: null, backdrop: null, overview: '',
      vote_average: 7.84, vote_count: 1234, genre_names: ['Science fiction'],
    };
    const next = { ...title, id: 2, name: 'Next feature', vote_average: 0, vote_count: 0 };
    const empty = { entries: [], excluded: [], undo: null };
    http.expectOne('/api/state').flush(empty);
    await Promise.resolve();
    fixture.detectChanges();
    http.expectOne('/api/showing?region=US&page=1').flush({
      items: [{ title, reason: 'Trending' }, { title: next, reason: 'Trending' }], next_page: null,
    });
    http.expectOne('/api/providers?region=US').flush([]);
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const button = page.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowDown"]');
    expect(button?.textContent).toContain('Already watched');
    expect(page.querySelector('.community-score')?.textContent).toMatch(/TMDB community.*7\.8\/10.*1,234 votes/);
    expect(page.querySelector('.genre-chips li')?.textContent).toBe('Science fiction');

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
    expect(page.querySelector('.community-score')).toBeNull();
    expect(page.querySelector('.genre-chips li')?.textContent).toBe('Science fiction');
    page.querySelector<HTMLButtonElement>('.feedback button')!.click();
    const undo = http.expectOne('/api/undo');
    expect(undo.request.body).toEqual({ token: 'undo-watched' });
    undo.flush(empty);
    await fixture.whenStable();
    expect(page.querySelector('.feature h3')?.textContent).toBe(title.name);
    http.verify();
  });

  it('filters an in-flight alias against changes from another tab before presenting the card', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const saved = {
      id: 1, type: 'movie', name: 'A Film', original: '', year: '2000',
      poster: null, backdrop: null, overview: '', equivalence_keys: ['confirmed-match'],
    };
    const alias = { ...saved, id: 2, name: 'An Alternate Title' };
    const remake = { ...saved, id: 3, year: '2020', equivalence_keys: ['remake'] };
    const pick = (title: typeof saved) => ({ title, reason: 'Trending' });
    fixture.detectChanges();
    http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
    await Promise.resolve();
    fixture.detectChanges();
    const oldDeck = http.expectOne('/api/showing?region=US&page=1');
    http.expectOne('/api/providers?region=US').flush([]);

    window.dispatchEvent(new Event('focus'));
    http.expectOne('/api/state').flush({
      entries: [{ title: saved, status: 'watchlist', loved: false, tonight: false }],
      excluded: ['movie:1'], excluded_equivalents: ['confirmed-match'], undo: 'from-other-tab',
    });
    await fixture.whenStable();
    oldDeck.flush({ items: [pick(alias), pick(remake)], next_page: null });
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('.feature h3')?.textContent).toBe('A Film');
    expect(page.querySelector('.title-meta')?.textContent).toContain('2020');
    http.verify();
  });

  it('loads the reading shelf only in Books and keeps a book status edit separate from cinema', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: 'cinema-only' });
    await Promise.resolve();
    fixture.detectChanges();
    http.expectOne('/api/showing?region=US&page=1').flush({ items: [], next_page: null });
    http.expectOne('/api/providers?region=US').flush([]);
    http.expectNone('/api/books/shelf');
    const page = fixture.nativeElement as HTMLElement;
    page.querySelector<HTMLButtonElement>('nav button:nth-child(4)')!.click();
    fixture.detectChanges();
    const book = { id: 'OL125W', title: 'A Book', authors: ['An Author'], year: 1997, cover: null };
    http.expectOne('/api/books/shelf').flush([{ book, status: 'to_read' }]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.querySelector('app-books-view .book-cover-fallback')).not.toBeNull();
    const select = page.querySelector<HTMLSelectElement>('app-books-view .book-card select')!;
    select.value = 'reading';
    select.dispatchEvent(new Event('change'));
    const edit = http.expectOne('/api/books/shelf');
    expect(edit.request.body).toEqual({ book, status: 'reading' });
    edit.flush([{ book, status: 'reading' }]);
    http.expectNone('/api/actions');
    await fixture.whenStable();
    http.expectOne('/api/books/deck/state').flush({
      entries: [{ book, status: 'reading' }], excluded: [book.id], undo: null,
    });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(select.value).toBe('reading');
    expect(page.querySelector('.feedback button')?.textContent).toContain('Undo');
    http.verify();
  });

  it('keeps the cinema action buttons and their focus through a slow refill', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const empty = { entries: [], excluded: [], undo: null };
    const movie = {
      id: 1, type: 'movie', name: 'A very long title '.repeat(18), original: '', year: '2001',
      poster: null, backdrop: null, overview: 'Full synopsis. '.repeat(100),
    };
    fixture.detectChanges();
    http.expectOne('/api/state').flush(empty);
    await Promise.resolve();
    fixture.detectChanges();
    http.expectOne('/api/showing?region=US&page=1').flush({ items: [{ title: movie, reason: 'Trending' }], next_page: 2 });
    http.expectOne('/api/providers?region=US').flush([]);
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const button = page.querySelector<HTMLButtonElement>('[data-choice="skip"].decision')!;
    button.focus({ preventScroll: true });
    for (const refresh of http.match('/api/state')) refresh.flush(empty);
    await fixture.whenStable();
    const y = button.getBoundingClientRect().top;
    button.click();
    http.expectOne('/api/actions').flush({ ...empty, excluded: ['movie:1'], undo: 'last' });
    await fixture.whenStable();
    fixture.detectChanges();
    const pending = http.expectOne('/api/showing?region=US&page=2');
    expect(page.querySelector('.stage-placeholder')?.textContent).toContain('Finding your next feature');
    expect(page.querySelector('[data-choice="skip"].decision')).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.getBoundingClientRect().top).toBe(y);
    pending.flush({ items: [{ title: { ...movie, id: 2, name: 'Short', overview: '' }, reason: 'Trending' }], next_page: null });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button.getBoundingClientRect().top).toBe(y);
    expect(button.getAttribute('aria-disabled')).toBe('false');
    http.verify();
  });

  it('restores independent availability and content settings when option lists arrive', async () => {
    const key = 'whatchnext-showing-filters';
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify({ region: 'IN', provider: '8', mix: 'indian' }));
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    try {
      fixture.detectChanges();
      http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
      await Promise.resolve();
      fixture.detectChanges();
      http.expectOne('/api/showing?region=IN&page=1&provider=8&mix=indian').flush({ items: [], next_page: null });
      http.expectOne('/api/providers?region=IN').flush([{ id: 8, name: 'Netflix' }]);
      await fixture.whenStable();
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      expect(page.querySelector<HTMLSelectElement>('[aria-label="Availability country"]')?.value).toBe('IN');
      expect(page.querySelector<HTMLSelectElement>('[aria-label="Content mix"]')?.value).toBe('indian');
      expect(page.querySelector<HTMLSelectElement>('[aria-label="Streaming service"]')?.value).toBe('8');
      http.verify();
    } finally {
      fixture.destroy();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });

  it('walks past four empty pages, then keeps the cursor after a positive action', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const library = { entries: [], excluded: [], undo: null };
    fixture.detectChanges();
    http.expectOne('/api/state').flush(library);
    await Promise.resolve();
    fixture.detectChanges();
    http.expectOne('/api/providers?region=US').flush([]);

    jasmine.clock().install();
    try {
      for (let page = 1; page <= 5; page++) {
        http.expectOne(`/api/showing?region=US&page=${page}`).flush({ items: [], next_page: page + 1 });
        await Promise.resolve();
        http.expectNone(`/api/showing?region=US&page=${page + 1}`);
        jasmine.clock().tick(1500);
        await Promise.resolve();
      }
      const title = {
        id: 4, type: 'movie', name: 'Found after five pages', original: '', year: '2020',
        poster: null, backdrop: null, overview: '',
      };
      http.expectOne('/api/showing?region=US&page=6').flush({ items: [{ title, reason: 'Trending' }], next_page: 7 });
      await Promise.resolve();
      fixture.detectChanges();
      const page = fixture.nativeElement as HTMLElement;
      expect(page.querySelector('.feature h3')?.textContent).toBe(title.name);
      page.querySelector<HTMLButtonElement>('.decision[data-choice="save"]')!.click();
      http.expectOne('/api/actions').flush({ entries: [], excluded: ['movie:4'], undo: 'save' });
      await Promise.resolve();
      http.expectNone('/api/showing?region=US&page=1');
      http.expectOne('/api/showing?region=US&page=7').flush({ items: [], next_page: 7 });
      await Promise.resolve();
      jasmine.clock().tick(1500);
      await Promise.resolve();
      http.expectOne('/api/showing?region=US&page=7').flush({ items: [], next_page: 7 });
      await Promise.resolve();
      fixture.detectChanges();
      expect(page.querySelector('.stage-placeholder')?.textContent).toContain('The catalog did not advance.');
      http.verify();
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
    }
  });

  it('pauses at the automatic search budget without exhausting or changing the selected service', async () => {
    const key = 'whatchnext-showing-filters';
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify({ region: 'IN', provider: '8', mix: 'indian' }));
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    const showing = (page: number) => `/api/showing?region=IN&page=${page}&provider=8&mix=indian`;
    jasmine.clock().install();
    try {
      fixture.detectChanges();
      http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
      await Promise.resolve();
      fixture.detectChanges();
      http.expectOne('/api/providers?region=IN').flush([]);
      for (let page = 1; page <= 16; page++) {
        http.expectOne(showing(page)).flush({ items: [], next_page: page + 1 });
        await Promise.resolve();
        jasmine.clock().tick(1500);
        await Promise.resolve();
      }
      fixture.detectChanges();
      http.expectNone(showing(17));
      const view = fixture.nativeElement as HTMLElement;
      const stage = view.querySelector('.stage-placeholder')!;
      expect(stage.textContent).toContain('Still more to search');
      expect(view.querySelector<HTMLSelectElement>('[aria-label="Streaming service"]')?.value).toBe('8');
      stage.querySelector<HTMLButtonElement>('button')!.click();
      http.expectOne(showing(17)).flush({ items: [], next_page: null });
      await Promise.resolve();
      fixture.detectChanges();
      expect(view.querySelector('.stage-placeholder')?.textContent).toContain('You’re caught up');
      http.verify();
    } finally {
      fixture.destroy();
      jasmine.clock().uninstall();
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    }
  });
});
