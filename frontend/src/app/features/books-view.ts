import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Subject, catchError, firstValueFrom, switchMap, timer } from 'rxjs';
import { errorMessage } from '../cinema-api';
import { CinemaState, acceptsShortcut } from '../cinema-state';
import { Icon } from '../icon';
import { StatusControl, StatusOption } from '../status-control';
import { Book, BookApi, ReadingDecision, ReadingEntry, ReadingStatus } from './book-api';
import { BookCover } from './book-cover';
import { BookDeck } from './book-deck';

const LABELS = { to_read: 'Want to read', reading: 'Reading', read: 'Read' };
export const READING_STATUSES: StatusOption<ReadingStatus>[] = [
  { value: 'to_read', label: 'Want to read', short: 'To read', icon: 'bookmark' },
  { value: 'reading', label: 'Reading', icon: 'book' },
  { value: 'read', label: 'Read', icon: 'check' },
];

@Component({
  selector: 'app-books-view',
  imports: [BookCover, BookDeck, Icon, StatusControl],
  templateUrl: './books-view.html',
  host: { '(window:keydown)': 'shortcut($event)' },
})
export class BooksView {
  private readonly api = inject(BookApi);
  private readonly state = inject(CinemaState);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('bookQuery');
  private readonly requests = new Subject<string>();
  private readonly channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('whatchnext-books');
  private refreshQueued = false;
  private syncing = false;
  private shelfRead = 0;
  protected readonly labels = LABELS;
  protected readonly shelves = ['to_read', 'reading', 'read'] as const;
  protected readonly statusOptions = READING_STATUSES;
  protected readonly pending = signal<{ id: string; status: ReadingStatus } | null>(null);
  protected readonly filter = signal<ReadingStatus | 'all'>('all');
  protected readonly entries = signal<ReadingEntry[]>([]);
  protected readonly filtered = computed(() =>
    this.entries().filter(entry => this.filter() === 'all' || entry.status === this.filter()));
  protected readonly counts = computed(() => {
    const counts = { to_read: 0, reading: 0, read: 0 };
    for (const entry of this.entries()) counts[entry.status]++;
    return counts;
  });
  protected readonly statusByBook = computed(() => new Map(this.entries().map(entry => [entry.book.id, entry.status])));
  protected readonly query = signal('');
  protected readonly selected = signal<number | null>(null);
  protected readonly results = signal<Book[]>([]);
  protected readonly showResults = signal(false);
  protected readonly searching = signal(false);
  protected readonly searchError = signal('');
  protected readonly shelfError = signal('');
  protected readonly loaded = signal(false);
  protected readonly loadingShelf = signal(false);
  protected readonly editing = signal(false);
  protected readonly deckEditing = signal(false);
  protected readonly deckSnapshot = signal<ReadingDecision | null>(null);
  protected readonly notice = signal('');
  protected readonly editError = signal('');

  constructor() {
    const refresh = () => { if (this.loaded() && this.state.panel() === 'books') void this.syncDeck(); };
    if (this.channel) this.channel.onmessage = refresh;
    window.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => {
      this.channel?.close();
      window.removeEventListener('focus', refresh);
    });
    effect(() => {
      if (this.state.panel() === 'books' && this.state.ready()) {
        untracked(() => void this.loadShelf());
      }
    });
    this.requests.pipe(
      switchMap(query => query ? timer(450).pipe(
        switchMap(() => this.api.search(query)),
        catchError(error => {
          this.searchError.set(errorMessage(error, 'Could not search Open Library.'));
          this.searching.set(false);
          return EMPTY;
        }),
      ) : EMPTY),
      takeUntilDestroyed(),
    ).subscribe(results => {
      this.results.set(results);
      this.searching.set(false);
    });
  }

  protected async loadShelf() {
    if (this.editing() || this.deckEditing() || this.loadingShelf()) return;
    const request = ++this.shelfRead;
    this.shelfError.set('');
    this.loadingShelf.set(true);
    try {
      const shelf = await firstValueFrom(this.api.shelf());
      if (request === this.shelfRead) this.entries.set(shelf);
      this.loaded.set(true);
    } catch (error) {
      this.shelfError.set(errorMessage(error, 'Could not load your reading shelf.'));
    } finally {
      this.loadingShelf.set(false);
    }
  }

  protected search(query = this.query()) {
    this.query.set(query);
    this.selected.set(null);
    this.results.set([]);
    this.searchError.set('');
    this.showResults.set(!!query.trim());
    this.searching.set(!!query.trim());
    this.requests.next(query.trim());
  }

  protected dismiss(event?: Event) {
    if (!this.showResults()) return;
    event?.preventDefault();
    this.searchInput()?.nativeElement.focus({ preventScroll: true });
    this.showResults.set(false);
  }

  protected onSearchKey(event: KeyboardEvent) {
    const results = this.results();
    if (!results.length || event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    this.showResults.set(true);
    if (event.key === 'Enter') {
      void this.edit(results[this.selected() ?? 0], event.shiftKey ? 'to_read' : 'read');
      return;
    }
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    const index = ((this.selected() ?? (offset > 0 ? -1 : 0)) + offset + results.length) % results.length;
    this.selected.set(index);
    document.getElementById(`book-result-${index}`)?.scrollIntoView({ block: 'nearest' });
  }

  /** The control keeps showing the persisted status; a failed save simply clears the pending marker. */
  protected async changeStatus(book: Book, status: ReadingStatus) {
    if (this.statusByBook().get(book.id) === status || this.pending()) return;
    this.pending.set({ id: book.id, status });
    try {
      await this.edit(book, status);
    } finally {
      this.pending.set(null);
    }
  }

  protected async edit(book: Book, status: ReadingStatus | 'remove') {
    if (!this.loaded() || this.editing() || this.deckEditing()) return false;
    this.shelfRead++;
    this.editError.set('');
    this.editing.set(true);
    try {
      this.entries.set(await firstValueFrom(this.api.edit(book, status)));
      this.channel?.postMessage('changed');
      this.refreshQueued = true;
      this.notice.set(`${status === 'remove' ? 'Removed from shelf' : LABELS[status]} · ${book.title}`);
      const input = this.searchInput()?.nativeElement;
      if (input && document.activeElement === input) input.select();
      return true;
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not save that book.'));
      return false;
    } finally {
      this.editing.set(false);
      if (this.refreshQueued) void this.syncDeck();
    }
  }

  protected updateFromDeck(result: ReadingDecision) {
    this.shelfRead++;
    this.entries.set(result.entries);
    this.channel?.postMessage('changed');
  }

  protected setDeckEditing(editing: boolean) {
    this.deckEditing.set(editing);
    if (!editing && this.refreshQueued) void this.syncDeck();
  }

  private async syncDeck() {
    this.refreshQueued = true;
    if (this.editing() || this.deckEditing() || this.syncing) return;
    this.refreshQueued = false;
    this.syncing = true;
    const revision = this.shelfRead;
    try {
      const snapshot = await firstValueFrom(this.api.deckState());
      if (revision !== this.shelfRead || this.editing() || this.deckEditing()) {
        this.refreshQueued = true;
      } else if (!this.refreshQueued) {
        this.entries.set(snapshot.entries);
        this.deckSnapshot.set(snapshot);
      }
    } catch {
      // The next focus or tab notification can retry.
    } finally {
      this.syncing = false;
      if (this.refreshQueued && !this.editing() && !this.deckEditing()) void this.syncDeck();
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (this.state.panel() === 'books' && event.key === '/' && acceptsShortcut(event)) {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    }
  }
}
