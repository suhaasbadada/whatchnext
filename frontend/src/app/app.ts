import { Component, DestroyRef, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Subject, catchError, firstValueFrom, switchMap, timer } from 'rxjs';
import {
  Availability, Choice, CinemaApi, Deck, Library, MediaType, Pick, Provider, Status, Title,
  errorMessage, image, titleKey,
} from './cinema-api';
import { TitleMetadata } from './title-metadata';

type Panel = 'showing' | 'library' | 'tonight';
type LibraryFilter = Status | 'all';
const SHORTCUTS = { ArrowLeft: 'skip', ArrowRight: 'save', ArrowUp: 'tonight', ArrowDown: 'watched' } as const;
type DeckChoice = (typeof SHORTCUTS)[keyof typeof SHORTCUTS];
const FEEDBACK: Record<Choice, string> = {
  watched: 'Marked watched', watching: 'Moved to watching', watchlist: 'Added to watchlist',
  love: 'Updated Loved it', remove: 'Removed from library', skip: 'Skipped',
  save: 'Saved to watchlist', tonight: 'Added to tonight', unshortlist: 'Removed from tonight',
};

@Component({
  selector: 'app-root',
  imports: [TitleMetadata],
  templateUrl: './app.html',
  host: { '(window:keydown)': 'shortcuts($event)' },
})
export class App {
  private readonly api = inject(CinemaApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private readonly searchRequests = new Subject<string>();
  private deckRequest = 0;
  private providerRequest = 0;
  private availabilityRequest = 0;
  private nextPage: number | null = 1;
  private lastPick: { pick: Pick; token: string; region: string; provider: string } | null = null;
  private gesture: { x: number; y: number; id: number } | null = null;

  protected readonly image = image;
  protected readonly key = titleKey;
  protected readonly regions = { US: 'United States', IN: 'India', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia' };
  protected readonly regionOptions = Object.entries(this.regions);
  protected readonly statuses = { watched: 'Watched', watching: 'Watching', watchlist: 'Watchlist' };
  protected readonly filters: { value: LibraryFilter; label: string }[] = [
    { value: 'all', label: 'All titles' }, { value: 'watched', label: 'Watched' },
    { value: 'watching', label: 'Watching' }, { value: 'watchlist', label: 'Watchlist' },
  ];
  protected readonly panel = signal<Panel>('showing');
  protected readonly library = signal<Library>({ entries: [], excluded: [], undo: null });
  protected readonly ready = signal(false);
  protected readonly loadError = signal('');
  protected readonly metadataBusy = signal(false);
  protected readonly moreMetadata = signal(false);
  protected readonly editing = signal(false);
  protected readonly notice = signal('');
  protected readonly editError = signal('');
  protected readonly filter = signal<LibraryFilter>('all');
  protected readonly statusByTitle = computed(() =>
    new Map(this.library().entries.map(entry => [titleKey(entry.title), entry.status])),
  );
  protected readonly entries = computed(() =>
    this.library().entries.filter(entry => entry.status && (this.filter() === 'all' || entry.status === this.filter())),
  );
  protected readonly tonight = computed(() => this.library().entries.filter(entry => entry.tonight));
  protected readonly watchedCount = computed(() => this.library().entries.filter(entry => entry.status === 'watched').length);

  protected readonly query = signal('');
  protected readonly kind = signal<MediaType | ''>('');
  protected readonly year = signal('');
  protected readonly searchOpen = signal(false);
  protected readonly results = signal<Title[]>([]);
  protected readonly selected = signal(0);
  protected readonly searching = signal(false);
  protected readonly searchError = signal('');

  protected readonly deck = signal<Pick[]>([]);
  protected readonly current = computed(() => this.deck()[0]);
  protected readonly deckBusy = signal(false);
  protected readonly deckError = signal('');
  protected readonly exhausted = signal(false);
  protected readonly region = signal<keyof typeof this.regions>('US');
  protected readonly provider = signal('');
  protected readonly providers = signal<Provider[]>([]);
  protected readonly providerError = signal('');
  protected readonly showingAvailability = signal(false);
  protected readonly availability = signal<Availability | null>(null);
  protected readonly availabilityError = signal('');

  constructor() {
    this.searchRequests.pipe(
      switchMap(query => query && !this.searchError() ? timer(230).pipe(
        switchMap(() => this.api.search(query, this.kind(), this.year())),
        catchError(error => {
          this.searchError.set(errorMessage(error, 'Search is temporarily unavailable.'));
          this.searching.set(false);
          return EMPTY;
        }),
      ) : EMPTY),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe(results => {
      this.results.set(results);
      this.searching.set(false);
    });
    void this.initialize();
  }

  protected async initialize() {
    this.loadError.set('');
    try {
      this.library.set(await firstValueFrom(this.api.state()));
      this.ready.set(true);
      if (this.panel() === 'library') void this.loadLibraryMetadata();
      void this.loadDeck();
      void this.loadProviders();
    } catch (error) {
      this.loadError.set(errorMessage(error, 'Could not load your local library.'));
    }
  }

  protected setPanel(panel: Panel) {
    this.panel.set(panel);
    this.searchOpen.set(false);
    if (panel === 'library') void this.loadLibraryMetadata();
  }

  protected async loadLibraryMetadata() {
    if (!this.ready() || this.metadataBusy() || !this.library().entries.some(({ title, status }) =>
      status && (title.vote_count == null || (title.vote_count > 0 && title.vote_average == null)),
    )) return;
    this.metadataBusy.set(true);
    this.moreMetadata.set(false);
    try {
      for (let batch = 0; batch < 3 && this.panel() === 'library'; batch++) {
        const { entries, more } = await firstValueFrom(this.api.enrichLibrary());
        const metadata = new Map(entries.map(({ title }) => [titleKey(title), title]));
        this.library.update(library => ({
          ...library,
          entries: library.entries.map(entry => {
            const current = entry.title;
            const fresh = metadata.get(titleKey(current));
            if (!fresh) return entry;
            const hasRating = current.vote_count != null &&
              (current.vote_count === 0 || current.vote_average != null);
            return {
              ...entry,
              title: {
                ...current,
                vote_average: hasRating ? current.vote_average : fresh.vote_average,
                vote_count: hasRating ? current.vote_count : fresh.vote_count,
                genre_names: current.genre_names?.length ? current.genre_names : fresh.genre_names,
              },
            };
          }),
        }));
        this.moreMetadata.set(more);
        if (!more) break;
      }
    } catch {
      this.moreMetadata.set(true);
    } finally {
      this.metadataBusy.set(false);
    }
  }

  protected search(query = this.query()) {
    this.query.set(query);
    this.results.set([]);
    this.selected.set(0);
    const year = this.year();
    const invalidYear = !!year && (!/^\d{4}$/.test(year) || +year < 1800 || +year > 2099);
    this.searchError.set(invalidYear ? 'Enter a four-digit year, 1800–2099.' : '');
    this.searchOpen.set(!!query.trim());
    this.searching.set(!!query.trim() && !invalidYear);
    this.searchRequests.next(query.trim());
  }

  protected changeKind(kind: MediaType | '') {
    this.kind.set(kind);
    this.search();
  }

  protected searchFocusOut(event: FocusEvent) {
    if (event.relatedTarget && !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)) {
      this.searchOpen.set(false);
    }
  }

  protected async changeStatus(title: Title, select: HTMLSelectElement) {
    if (!await this.act(title, select.value as Status)) {
      select.value = this.statusByTitle().get(titleKey(title)) ?? '';
    }
  }

  protected searchKey(event: KeyboardEvent) {
    const titles = this.results();
    if (event.key === 'Escape') {
      this.searchOpen.set(false);
    } else if (titles.length && ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      event.preventDefault();
      this.searchOpen.set(true);
      if (event.key === 'Enter') {
        void this.quickLog(titles[this.selected()], event.shiftKey ? 'watchlist' : 'watched');
      } else {
        this.selected.update(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + titles.length) % titles.length);
        document.getElementById(`result-${this.selected()}`)?.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  protected async quickLog(title: Title, status: Status) {
    if (await this.act(title, status)) {
      const input = this.searchInput()?.nativeElement;
      if (input && (document.activeElement === input || matchMedia('(pointer: fine)').matches)) {
        input.focus({ preventScroll: true });
        input.select();
      }
    }
  }

  protected async act(title: Title, choice: Choice, pick?: Pick) {
    if (!this.ready() || this.editing()) return false;
    this.editing.set(true);
    this.editError.set('');
    try {
      const previousToken = this.library().undo;
      const region = this.region();
      const provider = this.provider();
      const library = await firstValueFrom(this.api.act(title, choice));
      this.library.set(library);
      if (library.undo !== previousToken) {
        this.lastPick = pick && library.undo ? { pick, token: library.undo, region, provider } : null;
      }
      this.notice.set(`${FEEDBACK[choice]} · ${title.name}`);
      const oldTitle = this.current()?.title;
      this.deck.update(items => items.filter(item => !library.excluded.includes(titleKey(item.title))));
      if (this.current()?.title !== oldTitle) this.closeAvailability();
      if (!this.deck().length && !this.exhausted()) void this.loadDeck();
      return true;
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not save that change. Try again.'));
      return false;
    } finally {
      this.editing.set(false);
    }
  }

  protected async undo() {
    const token = this.library().undo;
    if (!token || this.editing()) return;
    this.editing.set(true);
    this.editError.set('');
    try {
      this.library.set(await firstValueFrom(this.api.undo(token)));
      this.notice.set('Last change undone');
      this.closeAvailability();
      if (this.lastPick?.token === token &&
          this.lastPick.region === this.region() && this.lastPick.provider === this.provider()) {
        const pick = this.lastPick.pick;
        this.deck.update(items => [pick, ...items.filter(item => titleKey(item.title) !== titleKey(pick.title))]);
        this.announceDeckReady();
      } else {
        this.resetDeck();
      }
      this.lastPick = null;
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not undo that change.'));
    } finally {
      this.editing.set(false);
    }
  }

  private announceDeckReady() {
    if (this.deckBusy()) {
      this.deckRequest++;
      this.deckBusy.set(false);
    }
    this.deckError.set('');
    this.exhausted.set(false);
    this.nextPage ??= 1;
  }

  protected async loadDeck() {
    if (this.deckBusy() || this.nextPage === null || !this.ready()) return;
    const request = ++this.deckRequest;
    this.deckBusy.set(true);
    this.deckError.set('');
    try {
      // Keep scanning after processed batches; an empty page is not the end of the catalog.
      for (let attempt = 0; attempt < 4 && this.nextPage !== null; attempt++) {
        const batch: Deck = await firstValueFrom(this.api.showing(this.region(), this.provider(), this.nextPage));
        if (request !== this.deckRequest) return;
        this.nextPage = batch.next_page;
        const excluded = new Set(this.library().excluded);
        const items = batch.items.filter(pick => !excluded.has(titleKey(pick.title)));
        if (items.length) {
          this.deck.set(items);
          return;
        }
      }
      this.exhausted.set(this.nextPage === null);
    } catch (error) {
      if (request === this.deckRequest) this.deckError.set(errorMessage(error, 'Could not load the next titles.'));
    } finally {
      if (request === this.deckRequest) this.deckBusy.set(false);
    }
  }

  protected resetDeck() {
    this.deckRequest++;
    this.deckBusy.set(false);
    this.exhausted.set(false);
    this.deck.set([]);
    this.nextPage = 1;
    this.closeAvailability();
    void this.loadDeck();
  }

  protected changeRegion(region: keyof typeof this.regions) {
    this.region.set(region);
    this.provider.set('');
    this.providers.set([]);
    void this.loadProviders();
    this.resetDeck();
  }

  protected async loadProviders() {
    const request = ++this.providerRequest;
    this.providerError.set('');
    try {
      const providers = await firstValueFrom(this.api.providers(this.region()));
      if (request === this.providerRequest) this.providers.set(providers);
    } catch {
      if (request === this.providerRequest) this.providerError.set('Services unavailable. Retry');
    }
  }

  protected async checkAvailability(title: Title) {
    if (this.showingAvailability()) {
      this.closeAvailability();
      return;
    }
    const request = ++this.availabilityRequest;
    this.showingAvailability.set(true);
    try {
      const data = await firstValueFrom(this.api.availability(title, this.region()));
      if (request === this.availabilityRequest) this.availability.set(data);
    } catch (error) {
      if (request === this.availabilityRequest) {
        this.availabilityError.set(errorMessage(error, 'Could not check availability.'));
      }
    }
  }

  private closeAvailability() {
    this.availabilityRequest++;
    this.showingAvailability.set(false);
    this.availability.set(null);
    this.availabilityError.set('');
  }

  protected decide(choice: DeckChoice) {
    const pick = this.current();
    if (pick) void this.act(pick.title, choice, pick);
  }

  protected shortcuts(event: KeyboardEvent) {
    const target = event.target;
    if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
        (target instanceof Element && target.closest('input, select, textarea, [contenteditable], a'))) return;
    if (event.key === '/') {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    } else if (this.panel() === 'showing' && this.current() && !this.searchOpen() && event.key in SHORTCUTS) {
      event.preventDefault();
      this.decide(SHORTCUTS[event.key as keyof typeof SHORTCUTS]);
    }
  }

  protected startGesture(event: PointerEvent) {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.gesture = { x: event.clientX, y: event.clientY, id: event.pointerId };
  }

  protected endGesture(event: PointerEvent) {
    const gesture = this.gesture;
    this.cancelGesture();
    if (!gesture || gesture.id !== event.pointerId) return;
    const x = event.clientX - gesture.x;
    const y = event.clientY - gesture.y;
    if (Math.abs(x) > 48 && Math.abs(x) > Math.abs(y) * 1.2) this.decide(x < 0 ? 'skip' : 'save');
    else if (y < -48 && -y > Math.abs(x) * 1.2) this.decide('tonight');
  }

  protected cancelGesture() { this.gesture = null; }
}
