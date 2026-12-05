import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, TemplateRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, firstValueFrom, takeUntil, timer } from 'rxjs';
import { Availability, CinemaApi, ContentMix, Deck, Pick, Provider, Title, deckExclusion, errorMessage, image, titleKey } from '../cinema-api';
import { CinemaState, acceptsShortcut } from '../cinema-state';
import { TypeMark } from '../icon';
import { TitleMetadata } from '../title-metadata';
import { DECK_ARROWS, DeckGesture, DeckSwipe, Direction } from './deck-gesture';

const SWIPES = { left: 'skip', right: 'save', up: 'tonight', down: 'watched' } as const;
type DeckChoice = (typeof SWIPES)[Direction];
const CHOICE_LABELS = { skip: 'Skip', save: 'Save', tonight: 'Tonight', watched: 'Watched' };
const REGIONS = { US: 'United States', IN: 'India', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia' };
type Region = keyof typeof REGIONS;
const MIXES = { auto: 'Auto', indian: 'Indian', global: 'Global' };
const PREFERENCES = 'whatchnext-showing-filters';
const AUTO_PAGE_LIMIT = 16;
const PAGE_DELAY = 420;
const BATCH_DELAY = 1400;

function savedFilters(): { region: Region; provider: string; mix: ContentMix } {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES) ?? '{}');
    return {
      region: Object.hasOwn(REGIONS, saved.region) ? saved.region : 'US',
      provider: typeof saved.provider === 'string' && /^[1-9]\d{0,8}$/.test(saved.provider) ? saved.provider : '',
      mix: Object.hasOwn(MIXES, saved.mix) ? saved.mix : 'auto',
    };
  } catch {
    return { region: 'US', provider: '', mix: 'auto' };
  }
}

@Component({
  selector: 'app-now-showing',
  imports: [TitleMetadata, NgTemplateOutlet, DeckGesture, TypeMark],
  templateUrl: './now-showing.html',
  host: { '(window:keydown)': 'shortcut($event)' },
})
export class NowShowing {
  readonly feedback = input.required<TemplateRef<unknown>>();
  private readonly details = viewChild<ElementRef<HTMLDialogElement>>('detailsDialog');
  private readonly listings = viewChild<ElementRef<HTMLDialogElement>>('availabilityDialog');
  private readonly gesture = viewChild(DeckGesture);
  private readonly api = inject(CinemaApi);
  protected readonly state = inject(CinemaState);
  protected readonly image = image;
  protected readonly regions = REGIONS;
  protected readonly regionOptions = Object.entries(REGIONS);
  protected readonly mixOptions = Object.entries(MIXES);
  private readonly preferences = savedFilters();

  private readonly deck = signal<Pick[]>([]);
  protected readonly current = computed(() => this.deck().at(0));
  protected readonly queued = computed(() => this.deck().at(1)?.title);
  protected readonly key = titleKey;
  protected readonly choiceLabels = CHOICE_LABELS;
  protected readonly swipes = SWIPES;
  protected readonly controlsUnavailable = computed(() =>
    !this.current() || this.state.editing() || !!this.gesture()?.leaving());
  protected readonly deckBusy = signal(false);
  protected readonly deckError = signal('');
  protected readonly exhausted = signal(false);
  protected readonly scanPaused = signal(false);
  protected readonly region = signal<Region>(this.preferences.region);
  protected readonly provider = signal(this.preferences.provider);
  protected readonly mix = signal<ContentMix>(this.preferences.mix);
  protected readonly providers = signal<Provider[]>([]);
  protected readonly hasSelectedProvider = computed(() =>
    this.providers().some(item => item.id.toString() === this.provider()));
  protected readonly providerError = signal('');
  protected readonly showingAvailability = signal(false);
  protected readonly availability = signal<Availability | null>(null);
  protected readonly availabilityError = signal('');

  private deckRequest = 0;
  private readonly cancelScan = new Subject<void>();
  private scanned = 0;
  private providerRequest = 0;
  private availabilityRequest = 0;
  private nextPage: number | null = 1;
  private lastPick: { pick: Pick; token: string; region: Region; provider: string; mix: ContentMix } | null = null;

  constructor() {
    effect(() => {
      const filters = { region: this.region(), provider: this.provider(), mix: this.mix() };
      try { localStorage.setItem(PREFERENCES, JSON.stringify(filters)); } catch { /* Optional browser preference. */ }
    });
    effect(() => {
      if (this.state.ready()) {
        untracked(() => void this.loadProviders());
      }
    });
    effect(() => {
      const showing = this.state.panel() === 'showing';
      if (!this.state.ready()) return;
      untracked(() => {
        if (showing) void this.loadDeck();
        else this.stopScan();
      });
    });
    inject(DestroyRef).onDestroy(() => this.cancelScan.next());
    this.state.libraryChanges.pipe(takeUntilDestroyed()).subscribe(change => {
      if (change.kind === 'undo') {
        this.restorePick(change.token);
        return;
      }
      const previous = this.current();
      const blocked = deckExclusion(this.state.library());
      this.deck.update(items => items.filter(item => !blocked(item.title)));
      if (this.current() !== previous) {
        this.closePanels();
      }
      // The server scores the next page against the latest library. Keep the
      // cursor rather than repeating earlier pages each time a title is logged.
      if (change.kind === 'edit' && change.choice === 'remove' && this.exhausted()) this.resetDeck();
      else void this.loadDeck();
    });
  }

  private stopScan() {
    this.deckRequest++;
    this.cancelScan.next();
    this.deckBusy.set(false);
  }

  private restorePick(token: string | null) {
    const previous = this.lastPick;
    this.lastPick = null;
    if (!previous || previous.token !== token ||
        previous.region !== this.region() || previous.provider !== this.provider() || previous.mix !== this.mix() ||
        deckExclusion(this.state.library())(previous.pick.title)) {
      const blocked = deckExclusion(this.state.library());
      this.deck.update(items => items.filter(item => !blocked(item.title)));
      if (this.exhausted() && !this.current()) this.resetDeck();
      else void this.loadDeck();
      return;
    }
    this.closePanels();
    const key = titleKey(previous.pick.title);
    this.deck.update(items => [previous.pick, ...items.filter(item => titleKey(item.title) !== key)]);
    this.stopScan();
    this.deckError.set('');
  }

  protected resumeDeck() {
    this.scanned = 0;
    this.scanPaused.set(false);
    this.deckError.set('');
    void this.loadDeck();
  }

  protected async loadDeck() {
    if (this.deckBusy() || this.current() || this.nextPage === null || !this.state.ready() ||
        this.state.panel() !== 'showing' || this.scanPaused() || this.deckError()) return;
    const request = ++this.deckRequest;
    this.deckBusy.set(true);
    let repeatedEmptyPage = false;
    try {
      while (this.nextPage !== null && this.scanned < AUTO_PAGE_LIMIT) {
        const page: number = this.nextPage;
        const batch: Deck | null = await firstValueFrom(
          this.api.showing(this.region(), this.provider(), page, this.mix()).pipe(takeUntil(this.cancelScan)),
          { defaultValue: null },
        );
        if (request !== this.deckRequest || !batch) return;
        const blocked = deckExclusion(this.state.library());
        const items = batch.items.filter(pick => !blocked(pick.title));
        const next = batch.next_page;
        if (next !== null && (!Number.isInteger(next) || next < page || next > 500)) {
          this.deckError.set('The catalog did not advance. Try again.');
          return;
        }
        if (!items.length && next === page && repeatedEmptyPage) {
          this.deckError.set('The catalog did not advance. Try again.');
          return;
        }
        repeatedEmptyPage = !items.length && next === page;
        this.nextPage = next;
        this.exhausted.set(next === null);
        if (items.length) {
          this.scanned = 0;
          this.deck.set(items);
          return;
        }
        this.scanned++;
        if (next === null || this.scanned >= AUTO_PAGE_LIMIT) break;
        // Pace cold provider requests and give longer searches a breather every four pages.
        const delay = this.scanned % 4 === 0 ? BATCH_DELAY : PAGE_DELAY;
        await firstValueFrom(timer(delay).pipe(takeUntil(this.cancelScan)), { defaultValue: null });
        if (request !== this.deckRequest) return;
      }
      this.scanPaused.set(this.nextPage !== null);
    } catch (error) {
      if (request === this.deckRequest) this.deckError.set(errorMessage(error, 'Could not load the next titles.'));
    } finally {
      if (request === this.deckRequest) this.deckBusy.set(false);
    }
  }

  protected resetDeck() {
    this.stopScan();
    this.exhausted.set(false);
    this.deck.set([]);
    this.nextPage = 1;
    this.closePanels();
    this.resumeDeck();
  }

  protected changeRegion(region: Region) {
    this.region.set(region);
    this.providers.set([]);
    void this.loadProviders();
    this.resetDeck();
  }

  protected changeMix(mix: ContentMix) {
    this.mix.set(mix);
    this.resetDeck();
  }

  protected changeProvider(provider: string) {
    this.provider.set(provider);
    this.resetDeck();
  }

  protected async loadProviders() {
    const request = ++this.providerRequest;
    this.providerError.set('');
    try {
      const providers = await firstValueFrom(this.api.providers(this.region()));
      if (request !== this.providerRequest) return;
      this.providers.set(providers);
    } catch {
      if (request === this.providerRequest) this.providerError.set('Services unavailable. Retry');
    }
  }

  protected openDetails() {
    if (this.current()) this.details()?.nativeElement.showModal();
  }

  protected async checkAvailability() {
    const title = this.current()?.title;
    if (!title || this.showingAvailability()) return;
    const request = ++this.availabilityRequest;
    this.showingAvailability.set(true);
    this.listings()?.nativeElement.showModal();
    try {
      const data = await firstValueFrom(this.api.availability(title, this.region()));
      if (request === this.availabilityRequest) this.availability.set(data);
    } catch (error) {
      if (request === this.availabilityRequest) {
        this.availabilityError.set(errorMessage(error, 'Could not check availability.'));
      }
    }
  }

  protected clearAvailability() {
    this.availabilityRequest++;
    this.showingAvailability.set(false);
    this.availability.set(null);
    this.availabilityError.set('');
  }

  private closePanels() {
    this.details()?.nativeElement.close();
    this.listings()?.nativeElement.close();
    this.clearAvailability();
  }

  protected async decide(choice: DeckChoice) {
    const pick = this.current();
    if (!pick || this.controlsUnavailable()) return;
    this.gesture()?.reset();
    await this.applyDecision(pick, choice);
  }

  private async applyDecision(pick: Pick, choice: DeckChoice, swipe?: DeckSwipe) {
    const previousToken = this.state.library().undo;
    const region = this.region();
    const provider = this.provider();
    const mix = this.mix();
    try {
      if (await this.state.act(pick.title, choice, swipe?.exit)) {
        const token = this.state.library().undo;
        if (token && token !== previousToken) this.lastPick = { pick, token, region, provider, mix };
      }
    } finally {
      if (this.current() === pick) swipe?.recover();
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (this.state.panel() === 'showing' && !this.state.searchOpen() &&
        !this.details()?.nativeElement.open && !this.listings()?.nativeElement.open &&
        event.key in DECK_ARROWS && acceptsShortcut(event) &&
        (this.current() || (event.target instanceof Element && event.target.closest('.feature-actions, .deck-feedback')))) {
      event.preventDefault();
      if (!this.controlsUnavailable()) void this.swipe(DECK_ARROWS[event.key as keyof typeof DECK_ARROWS]);
    }
  }

  protected swipe(direction: Direction) {
    return this.decide(SWIPES[direction]);
  }

  protected dragChoice(swipe: DeckSwipe) {
    const pick = this.current();
    if (!pick || this.state.editing()) {
      swipe.recover();
      return;
    }
    void this.applyDecision(pick, SWIPES[swipe.direction], swipe);
  }
}
