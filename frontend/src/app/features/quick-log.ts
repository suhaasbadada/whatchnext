import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Subject, catchError, switchMap, timer } from 'rxjs';
import { CinemaApi, MediaType, Status, Title, errorMessage, image, titleKey } from '../cinema-api';
import { CinemaState, STATUSES, acceptsShortcut } from '../cinema-state';
import { TitleMetadata } from '../title-metadata';

@Component({
  selector: 'app-quick-log',
  imports: [TitleMetadata],
  templateUrl: './quick-log.html',
  host: { '(window:keydown)': 'shortcut($event)' },
})
export class QuickLog {
  private readonly api = inject(CinemaApi);
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private readonly requests = new Subject<string>();
  protected readonly state = inject(CinemaState);
  protected readonly statuses = STATUSES;
  protected readonly image = image;
  protected readonly key = titleKey;
  protected readonly query = signal('');
  protected readonly kind = signal<MediaType | ''>('');
  protected readonly year = signal('');
  protected readonly results = signal<Title[]>([]);
  protected readonly selected = signal(0);
  protected readonly searching = signal(false);
  protected readonly searchError = signal('');

  constructor() {
    this.requests.pipe(
      switchMap(query => query && !this.searchError() ? timer(230).pipe(
        switchMap(() => this.api.search(query, this.kind(), this.year())),
        catchError(error => {
          this.searchError.set(errorMessage(error, 'Search is temporarily unavailable.'));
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

  protected search(query = this.query()) {
    this.query.set(query);
    this.results.set([]);
    this.selected.set(0);
    const year = this.year();
    const invalidYear = !!year && (!/^\d{4}$/.test(year) || +year < 1800 || +year > 2099);
    this.searchError.set(invalidYear ? 'Enter a four-digit year, 1800–2099.' : '');
    this.state.searchOpen.set(!!query.trim());
    this.searching.set(!!query.trim() && !invalidYear);
    this.requests.next(query.trim());
  }

  protected changeKind(kind: MediaType | '') {
    this.kind.set(kind);
    this.search();
  }

  protected searchFocusOut(event: FocusEvent) {
    if (event.relatedTarget && !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)) {
      this.state.searchOpen.set(false);
    }
  }

  protected searchKey(event: KeyboardEvent) {
    const titles = this.results();
    if (event.key === 'Escape') {
      this.state.searchOpen.set(false);
    } else if (titles.length && ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      event.preventDefault();
      this.state.searchOpen.set(true);
      if (event.key === 'Enter') {
        void this.quickLog(titles[this.selected()], event.shiftKey ? 'watchlist' : 'watched');
      } else {
        this.selected.update(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + titles.length) % titles.length);
        document.getElementById(`result-${this.selected()}`)?.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  protected async quickLog(title: Title, status: Status) {
    if (await this.state.act(title, status)) {
      const input = this.searchInput()?.nativeElement;
      if (input && (document.activeElement === input || matchMedia('(pointer: fine)').matches)) {
        input.focus({ preventScroll: true });
        input.select();
      }
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (event.key === '/' && acceptsShortcut(event)) {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    }
  }
}
