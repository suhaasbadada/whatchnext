import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Subject, catchError, switchMap, timer } from 'rxjs';
import { CinemaApi, MediaType, Status, Title, errorMessage, image, titleKey } from '../cinema-api';
import { CinemaState, STATUSES, acceptsShortcut } from '../cinema-state';
import { Icon, TypeMark } from '../icon';
import { TitleMetadata } from '../title-metadata';

@Component({
  selector: 'app-quick-log',
  imports: [Icon, TitleMetadata, TypeMark],
  templateUrl: './quick-log.html',
  host: { '(window:keydown)': 'shortcut($event)', '(document:pointerdown)': 'dismissOutside($event)' },
})
export class QuickLog {
  private readonly api = inject(CinemaApi);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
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
  protected readonly selected = signal<number | null>(null);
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
    this.selected.set(null);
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
    if (!event.isComposing && titles.length && ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
      event.preventDefault();
      this.state.searchOpen.set(true);
      if (event.key === 'Enter') {
        void this.quickLog(titles[this.selected() ?? 0], event.shiftKey ? 'watchlist' : 'watched');
      } else {
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        this.selected.update(index => ((index ?? (direction > 0 ? -1 : 0)) + direction + titles.length) % titles.length);
        document.getElementById(`result-${this.selected()}`)?.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  protected async quickLog(title: Title, status: Status, activation?: MouseEvent) {
    if (await this.state.act(title, status)) {
      const input = this.searchInput()?.nativeElement;
      if (input && activation?.detail === 0 && this.state.panel() !== 'books' &&
          (document.activeElement === document.body || document.activeElement === activation.target)) {
        input.focus({ preventScroll: true });
      }
      if (input && document.activeElement === input) input.select();
    }
  }

  protected shortcut(event: KeyboardEvent) {
    if (this.state.panel() !== 'books' && !document.querySelector('dialog[open]') &&
        event.key === '/' && acceptsShortcut(event)) {
      event.preventDefault();
      this.searchInput()?.nativeElement.focus();
    }
  }

  protected keepSearchFocus(event: PointerEvent) {
    if (event.pointerType === 'mouse' && document.activeElement === this.searchInput()?.nativeElement) {
      event.preventDefault();
    }
  }

  protected dismiss(event?: Event) {
    if (!this.state.searchOpen()) return;
    event?.preventDefault();
    this.searchInput()?.nativeElement.focus({ preventScroll: true });
    this.state.searchOpen.set(false);
  }

  protected dismissOutside(event: PointerEvent) {
    if (event.target instanceof Node && !this.element.nativeElement.contains(event.target)) {
      this.state.searchOpen.set(false);
    }
  }
}
