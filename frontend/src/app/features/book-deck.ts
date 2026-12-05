import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { errorMessage } from '../cinema-api';
import { acceptsShortcut } from '../cinema-state';
import { Icon } from '../icon';
import { Book, BookApi, NextRead, ReadingChoice, ReadingDecision, ReadingEntry } from './book-api';
import { BookCover } from './book-cover';
import { DECK_ARROWS, DeckGesture, DeckSwipe, Direction } from './deck-gesture';

const CHOICES = { left: 'pass', right: 'to_read', up: 'reading', down: 'read' } as const;
const LABELS = { pass: 'Pass', to_read: 'Want to read', reading: 'Reading', read: 'Already read' };
const TONES = { pass: 'skip', to_read: 'save', reading: 'tonight', read: 'watched' };
interface BookPick { book: Book; reason: string }

@Component({
  selector: 'app-book-deck',
  imports: [BookCover, DeckGesture, Icon],
  templateUrl: './book-deck.html',
})
export class BookDeck {
  readonly shelf = input.required<ReadingEntry[]>();
  readonly locked = input(false);
  readonly sharedState = input<ReadingDecision | null>(null);
  readonly shelfChanged = output<ReadingDecision>();
  readonly editingChanged = output<boolean>();
  private readonly api = inject(BookApi);
  private readonly gesture = viewChild(DeckGesture);
  protected readonly labels = LABELS;
  protected readonly choices = CHOICES;
  protected readonly tones = TONES;
  protected readonly queue = signal<BookPick[]>([]);
  private readonly available = computed(() => this.queue().filter(item => !this.onShelf().has(item.book.id)));
  protected readonly current = computed(() => this.available().at(0));
  protected readonly queued = computed(() => this.available().at(1));
  protected readonly started = signal(false);
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly exhausted = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');
  protected readonly undoToken = signal<string | null>(null);
  protected readonly unavailable = computed(() =>
    !this.current() || this.locked() || this.editing() || !!this.gesture()?.leaving());
  private readonly onShelf = computed(() => new Set(this.shelf().map(entry => entry.book.id)));
  private readonly blocked = signal(new Set<string>());
  private previous: BookPick | null = null;
  private nextPage: number | null = 1;
  private revision = 0;

  constructor() {
    effect(() => {
      const snapshot = this.sharedState();
      if (snapshot) untracked(() => {
        if (snapshot.undo !== this.undoToken()) this.previous = null;
        this.update(snapshot);
      });
    });
    effect(() => {
      if (this.started() && !this.current() && !this.editing() && !this.locked()) {
        untracked(() => {
          if (!this.error()) void this.load();
        });
      }
    });
  }

  protected async load() {
    if (this.locked() || this.busy() || this.nextPage === null || this.current()) return;
    const revision = this.revision;
    this.started.set(true);
    this.busy.set(true);
    this.error.set('');
    try {
      for (let attempt = 0; this.nextPage !== null && attempt < 2; attempt++) {
        const snapshot = this.sharedState();
        const batch: NextRead = await firstValueFrom(this.api.next(this.nextPage));
        if (revision !== this.revision) return;
        this.nextPage = batch.next_page;
        if (snapshot === this.sharedState()) this.undoToken.set(batch.undo);
        const reason = batch.author ? `More by ${batch.author}` : `Open Library · ${batch.subject ?? 'Discover books'}`;
        const usable = batch.books.filter(book => !this.onShelf().has(book.id) && !this.blocked().has(book.id));
        if (usable.length) {
          this.queue.set(usable.map(book => ({ book, reason })));
          return;
        }
      }
      this.exhausted.set(this.nextPage === null);
    } catch (error) {
      if (revision === this.revision) this.error.set(errorMessage(error, 'Could not load Next Read.'));
    } finally {
      this.busy.set(false);
    }
  }

  protected async decide(choice: ReadingChoice) {
    const pick = this.current();
    if (!pick || this.unavailable()) return;
    this.gesture()?.reset();
    await this.applyDecision(pick, choice);
  }

  private async applyDecision(pick: BookPick, choice: ReadingChoice, swipe?: DeckSwipe) {
    this.editing.set(true);
    this.editingChanged.emit(true);
    this.error.set('');
    try {
      const result = await firstValueFrom(this.api.decide(pick.book, choice));
      if (swipe) await swipe.exit;
      this.update(result);
      this.shelfChanged.emit(result);
      this.previous = pick;
      this.notice.set(`${LABELS[choice]} · ${pick.book.title}`);
      if (choice !== 'pass') {
        this.nextPage = 1;
        this.exhausted.set(false);
      }
    } catch (error) {
      this.error.set(errorMessage(error, 'Could not save that choice.'));
      if (error instanceof HttpErrorResponse && error.status === 409) {
        this.queue.update(items => items.filter(item => item.book.id !== pick.book.id));
      }
    } finally {
      if (this.current() === pick) swipe?.recover();
      this.editing.set(false);
      this.editingChanged.emit(false);
    }
  }

  protected async undo() {
    const token = this.undoToken();
    if (!token || this.editing() || this.locked()) return;
    this.editing.set(true);
    this.editingChanged.emit(true);
    this.error.set('');
    try {
      const result = await firstValueFrom(this.api.undo(token));
      this.revision++;
      this.update(result);
      this.shelfChanged.emit(result);
      if (result.restored) {
        const book = result.restored;
        const pick = { book, reason: this.previous?.reason ?? 'Returned to your deck' };
        this.queue.update(items => [pick, ...items.filter(item => item.book.id !== book.id)]);
      }
      this.previous = null;
      this.notice.set('Last Next Read choice undone');
    } catch (error) {
      this.error.set(errorMessage(error, 'Could not undo that choice.'));
      if (error instanceof HttpErrorResponse && error.status === 409) this.undoToken.set(null);
    } finally {
      this.editing.set(false);
      this.editingChanged.emit(false);
    }
  }

  private update(result: ReadingDecision) {
    const excluded = new Set(result.excluded);
    this.queue.update(items => items.filter(item => !excluded.has(item.book.id)));
    this.undoToken.set(result.undo);
    this.blocked.set(excluded);
  }

  protected swipe(direction: Direction) { return this.decide(CHOICES[direction]); }

  protected dragChoice(swipe: DeckSwipe) {
    const pick = this.current();
    if (!pick || this.editing() || this.locked()) {
      swipe.recover();
      return;
    }
    void this.applyDecision(pick, CHOICES[swipe.direction], swipe);
  }

  protected shortcut(event: KeyboardEvent) {
    if (event.key in DECK_ARROWS && acceptsShortcut(event)) {
      event.preventDefault();
      if (!this.unavailable()) void this.swipe(DECK_ARROWS[event.key as keyof typeof DECK_ARROWS]);
    }
  }
}
