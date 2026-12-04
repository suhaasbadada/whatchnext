import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { Availability, CinemaApi, Deck, Pick, Provider, Title, deckExclusion, errorMessage, image, titleKey } from '../cinema-api';
import { CinemaState, acceptsShortcut } from '../cinema-state';
import { TitleMetadata } from '../title-metadata';

const SHORTCUTS = { ArrowLeft: 'skip', ArrowRight: 'save', ArrowUp: 'tonight', ArrowDown: 'watched' } as const;
type DeckChoice = (typeof SHORTCUTS)[keyof typeof SHORTCUTS];
const REGIONS = { US: 'United States', IN: 'India', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia' };
type Region = keyof typeof REGIONS;

@Component({
  selector: 'app-now-showing',
  imports: [TitleMetadata],
  templateUrl: './now-showing.html',
  host: { '(window:keydown)': 'shortcut($event)' },
})
export class NowShowing {
  private readonly api = inject(CinemaApi);
  protected readonly state = inject(CinemaState);
  protected readonly image = image;
  protected readonly regions = REGIONS;
  protected readonly regionOptions = Object.entries(REGIONS);

  private readonly deck = signal<Pick[]>([]);
  protected readonly current = computed(() => this.deck()[0]);
  protected readonly deckBusy = signal(false);
  protected readonly deckError = signal('');
  protected readonly exhausted = signal(false);
  protected readonly region = signal<Region>('US');
  protected readonly provider = signal('');
  protected readonly providers = signal<Provider[]>([]);
  protected readonly providerError = signal('');
  protected readonly showingAvailability = signal(false);
  protected readonly availability = signal<Availability | null>(null);
  protected readonly availabilityError = signal('');

  private deckRequest = 0;
  private providerRequest = 0;
  private availabilityRequest = 0;
  private nextPage: number | null = 1;
  private lastPick: { pick: Pick; token: string; region: Region; provider: string } | null = null;
  private gesture: { x: number; y: number; id: number } | null = null;

  constructor() {
    effect(() => {
      if (this.state.ready()) {
        untracked(() => {
          void this.loadDeck();
          void this.loadProviders();
        });
      }
    });
    this.state.libraryChanges.pipe(takeUntilDestroyed()).subscribe(change => {
      if (change.kind === 'undo') {
        this.restorePick(change.token);
        return;
      }
      const previous = this.current();
      const blocked = deckExclusion(this.state.library());
      this.deck.update(items => items.filter(item => !blocked(item.title)));
      if (this.current() !== previous) this.closeAvailability();
      if (change.kind === 'sync' ? change.refreshDeck : change.choice !== 'skip') this.refreshNextBatch();
      if (!this.deck().length && !this.exhausted()) void this.loadDeck();
    });
  }

  private refreshNextBatch() {
    // Leave the current card and its Undo intact, but rank the next batch with the new history.
    this.nextPage = 1;
    this.exhausted.set(false);
    if (this.deckBusy()) {
      this.deckRequest++;
      this.deckBusy.set(false);
    }
  }

  private restorePick(token: string | null) {
    const previous = this.lastPick;
    this.lastPick = null;
    if (!previous || previous.token !== token ||
        previous.region !== this.region() || previous.provider !== this.provider() ||
        deckExclusion(this.state.library())(previous.pick.title)) {
      this.resetDeck();
      return;
    }
    this.closeAvailability();
    const key = titleKey(previous.pick.title);
    this.deck.update(items => [previous.pick, ...items.filter(item => titleKey(item.title) !== key)]);
    if (this.deckBusy()) {
      this.deckRequest++;
      this.deckBusy.set(false);
    }
    this.deckError.set('');
    this.exhausted.set(false);
    this.nextPage ??= 1;
  }

  protected async loadDeck() {
    if (this.deckBusy() || this.nextPage === null || !this.state.ready()) return;
    const request = ++this.deckRequest;
    this.deckBusy.set(true);
    this.deckError.set('');
    try {
      // An empty page of already processed titles is not the end of the catalog.
      for (let attempt = 0; attempt < 4 && this.nextPage !== null; attempt++) {
        const batch: Deck = await firstValueFrom(this.api.showing(this.region(), this.provider(), this.nextPage));
        if (request !== this.deckRequest) return;
        this.nextPage = batch.next_page;
        const blocked = deckExclusion(this.state.library());
        const items = batch.items.filter(pick => !blocked(pick.title));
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

  protected changeRegion(region: Region) {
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

  protected async decide(choice: DeckChoice) {
    const pick = this.current();
    if (!pick) return;
    const previousToken = this.state.library().undo;
    const region = this.region();
    const provider = this.provider();
    if (await this.state.act(pick.title, choice)) {
      const token = this.state.library().undo;
      if (token && token !== previousToken) this.lastPick = { pick, token, region, provider };
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (this.state.panel() === 'showing' && !this.state.searchOpen() && this.current() &&
        event.key in SHORTCUTS && acceptsShortcut(event)) {
      event.preventDefault();
      void this.decide(SHORTCUTS[event.key as keyof typeof SHORTCUTS]);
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
    if (Math.abs(x) > 48 && Math.abs(x) > Math.abs(y) * 1.2) void this.decide(x < 0 ? 'skip' : 'save');
    else if (y < -48 && -y > Math.abs(x) * 1.2) void this.decide('tonight');
  }

  protected cancelGesture() { this.gesture = null; }
}
