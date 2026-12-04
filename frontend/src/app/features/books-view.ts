import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Subject, catchError, firstValueFrom, switchMap, timer } from 'rxjs';
import { errorMessage } from '../cinema-api';
import { CinemaState, acceptsShortcut } from '../cinema-state';
import { Book, BookApi, NextRead, ReadingEntry, ReadingStatus } from './book-api';
import { BookCover } from './book-cover';

const LABELS = { to_read: 'Want to read', reading: 'Reading', read: 'Read' };

@Component({
  selector: 'app-books-view',
  imports: [BookCover],
  templateUrl: './books-view.html',
  host: { '(window:keydown)': 'shortcut($event)' },
})
export class BooksView {
  private readonly api = inject(BookApi);
  private readonly state = inject(CinemaState);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('bookQuery');
  private readonly requests = new Subject<string>();
  private shelfRead = 0;
  protected readonly labels = LABELS;
  protected readonly shelves = ['to_read', 'reading', 'read'] as const;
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
  protected readonly notice = signal('');
  protected readonly editError = signal('');
  protected readonly nextRead = signal<NextRead | null>(null);
  protected readonly nextBusy = signal(false);
  protected readonly nextError = signal('');

  constructor() {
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
    if (this.editing() || this.loadingShelf()) return;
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

  protected async changeStatus(book: Book, select: HTMLSelectElement) {
    if (!await this.edit(book, select.value as ReadingStatus)) {
      select.value = this.statusByBook().get(book.id) ?? '';
    }
  }

  protected async edit(book: Book, status: ReadingStatus | 'remove') {
    if (!this.loaded() || this.editing()) return false;
    this.shelfRead++;
    this.editError.set('');
    this.editing.set(true);
    try {
      this.entries.set(await firstValueFrom(this.api.edit(book, status)));
      this.nextRead.set(null);
      this.notice.set(`${status === 'remove' ? 'Removed from shelf' : LABELS[status]} · ${book.title}`);
      const input = this.searchInput()?.nativeElement;
      if (input && document.activeElement === input) input.select();
      return true;
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not save that book.'));
      return false;
    } finally {
      this.editing.set(false);
    }
  }

  protected async findNext() {
    if (this.nextBusy()) return;
    const revision = this.shelfRead;
    this.nextError.set('');
    this.nextBusy.set(true);
    try {
      const next = await firstValueFrom(this.api.next());
      if (revision === this.shelfRead) this.nextRead.set(next);
    } catch (error) {
      this.nextError.set(errorMessage(error, 'Could not find a next read.'));
    } finally {
      this.nextBusy.set(false);
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (this.state.panel() === 'books' && event.key === '/' && acceptsShortcut(event)) {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    }
  }
}
