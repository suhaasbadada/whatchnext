import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom } from 'rxjs';
import { Availability, CinemaApi, Deck, Pick, Provider, Title, deckExclusion, errorMessage, image, titleKey } from '../cinema-api';
import { CinemaState, acceptsShortcut } from '../cinema-state';
import { TitleMetadata } from '../title-metadata';

const SHORTCUTS = { ArrowLeft: 'skip', ArrowRight: 'save', ArrowUp: 'tonight', ArrowDown: 'watched' } as const;
type DeckChoice = (typeof SHORTCUTS)[keyof typeof SHORTCUTS];
const CHOICE_LABELS = { skip: 'Skip', save: 'Save', tonight: 'Tonight', watched: 'Watched' };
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
  protected readonly queued = computed(() => this.deck().at(1)?.title);
  protected readonly key = titleKey;
  protected readonly choiceLabels = CHOICE_LABELS;
  protected readonly drag = signal({ x: 0, y: 0 });
  protected readonly dragging = signal(false);
  protected readonly leaving = signal(false);
  protected readonly gestureChoice = signal<DeckChoice | null>(null);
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
  private gesture: { x: number; y: number; id: number; threshold: number; pick: Pick } | null = null;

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
      if (this.current() !== previous) {
        this.cancelGesture();
        this.closeAvailability();
      }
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
    this.cancelGesture();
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
    if (!pick || this.leaving()) return;
    this.cancelGesture();
    await this.applyDecision(pick, choice);
  }

  private async applyDecision(pick: Pick, choice: DeckChoice) {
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
    const pick = this.current();
    if (!pick || !event.isPrimary || event.button !== 0 || this.state.editing() || this.leaving()) return;
    const poster = event.currentTarget as HTMLElement;
    poster.setPointerCapture(event.pointerId);
    this.gesture = {
      x: event.clientX, y: event.clientY, id: event.pointerId, pick,
      threshold: Math.max(44, Math.min(86, poster.clientWidth * .36)),
    };
    this.dragging.set(true);
  }

  protected moveGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    const x = event.clientX - gesture.x;
    const y = event.clientY - gesture.y;
    this.drag.set({ x, y });
    this.gestureChoice.set(choiceForDrag(x, y, gesture.threshold));
  }

  protected async endGesture(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    this.moveGesture(event);
    const choice = this.gestureChoice();
    const { x, y } = this.drag();
    this.gesture = null;
    this.dragging.set(false);
    if (!choice || this.current() !== gesture.pick) {
      this.cancelGesture();
      return;
    }
    const poster = event.currentTarget as HTMLElement;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && typeof poster.animate === 'function') {
      this.leaving.set(true);
      const travel = Math.max(240, poster.clientWidth * 1.8);
      const horizontal = choice === 'skip' ? -travel : choice === 'save' ? travel : x;
      const vertical = choice === 'tonight' ? -travel : choice === 'watched' ? travel : y;
      const animation = poster.animate([
        { transform: getComputedStyle(poster).transform, opacity: 1 },
        { transform: `translate(${horizontal}px, ${vertical}px) rotate(${horizontal / 20}deg)`, opacity: 0 },
      ], { duration: 185, easing: 'cubic-bezier(.2,.65,.35,1)', fill: 'forwards' });
      try {
        await animation.finished.catch(() => undefined);
        if (this.current() === gesture.pick) await this.applyDecision(gesture.pick, choice);
      } finally {
        animation.cancel();
        this.leaving.set(false);
        this.cancelGesture();
      }
    } else {
      this.cancelGesture();
      if (this.current() === gesture.pick) await this.applyDecision(gesture.pick, choice);
    }
  }

  protected cancelGesture(event?: PointerEvent) {
    if (event && this.gesture?.id !== event.pointerId) return;
    this.gesture = null;
    this.dragging.set(false);
    this.drag.set({ x: 0, y: 0 });
    this.gestureChoice.set(null);
  }
}

function choiceForDrag(x: number, y: number, threshold: number): DeckChoice | null {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  if (horizontal >= threshold && horizontal > vertical * 1.15) return x < 0 ? 'skip' : 'save';
  if (vertical >= threshold && vertical > horizontal * 1.15) return y < 0 ? 'tonight' : 'watched';
  return null;
}
