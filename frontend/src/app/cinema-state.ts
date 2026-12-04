import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { Subject, firstValueFrom } from 'rxjs';
import { Choice, CinemaApi, Entry, Library, Title, errorMessage, titleKey } from './cinema-api';

export type Panel = 'showing' | 'library' | 'tonight' | 'books';
export const STATUSES = { watched: 'Watched', watching: 'Watching', watchlist: 'Watchlist' };

const FEEDBACK: Record<Choice, string> = {
  watched: 'Marked watched', watching: 'Moved to watching', watchlist: 'Added to watchlist',
  love: 'Updated Loved it', remove: 'Removed from library', skip: 'Skipped',
  save: 'Saved to watchlist', tonight: 'Added to tonight', unshortlist: 'Removed from tonight',
};

export function acceptsShortcut(event: KeyboardEvent) {
  const target = event.target;
  return !event.defaultPrevented && !event.repeat && !event.altKey && !event.metaKey && !event.ctrlKey &&
    !(target instanceof Element && target.closest('input, select, textarea, [contenteditable], a'));
}

@Injectable()
export class CinemaState {
  private readonly api = inject(CinemaApi);
  private readonly changes = new Subject<
    { kind: 'edit'; choice: Choice; token: string | null } | { kind: 'undo'; token: string } |
    { kind: 'sync'; refreshDeck: boolean }
  >();
  private readonly channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('whatchnext-library');
  private refreshing = false;
  private refreshPending = false;
  private editRevision = 0;
  readonly libraryChanges = this.changes.asObservable();
  private readonly snapshot = signal<Library>({ entries: [], excluded: [], undo: null });
  private readonly metadata = signal(new Map<string, Title>());

  readonly panel = signal<Panel>('showing');
  readonly searchOpen = signal(false);
  readonly ready = signal(false);
  readonly loadError = signal('');
  readonly editing = signal(false);
  readonly notice = signal('');
  readonly editError = signal('');
  readonly library = computed(() => {
    const library = this.snapshot();
    const metadata = this.metadata();
    if (!metadata.size) return library;
    return {
      ...library,
      entries: library.entries.map(entry => {
        const title = entry.title;
        const fresh = metadata.get(titleKey(title));
        if (!fresh) return entry;
        const rated = title.vote_count != null && (title.vote_count === 0 || title.vote_average != null);
        return {
          ...entry,
          title: {
            ...title,
            vote_average: rated ? title.vote_average : fresh.vote_average,
            vote_count: rated ? title.vote_count : fresh.vote_count,
            genres: title.genres?.length ? title.genres : fresh.genres,
            genre_names: title.genre_names?.length ? title.genre_names : fresh.genre_names,
          },
        };
      }),
    };
  });
  readonly statusByTitle = computed(() => new Map(
    this.library().entries.map(entry => [titleKey(entry.title), entry.status]),
  ));
  readonly tonight = computed(() => this.library().entries.filter(entry => entry.tonight));

  constructor() {
    if (this.channel) this.channel.onmessage = () => this.refresh();
    const focus = () => this.refresh();
    window.addEventListener('focus', focus);
    inject(DestroyRef).onDestroy(() => {
      this.channel?.close();
      window.removeEventListener('focus', focus);
    });
  }

  setPanel(panel: Panel) {
    this.panel.set(panel);
    this.searchOpen.set(false);
  }

  updateMetadata(entries: Entry[]) {
    this.metadata.set(new Map(entries.map(({ title }) => [titleKey(title), title])));
  }

  async initialize() {
    this.loadError.set('');
    try {
      this.snapshot.set(await firstValueFrom(this.api.state()));
      this.ready.set(true);
      if (this.refreshPending) void this.refresh();
    } catch (error) {
      this.loadError.set(errorMessage(error, 'Could not load your local library.'));
    }
  }

  private async refresh() {
    this.refreshPending = true;
    if (!this.ready() || this.refreshing || this.editing()) return;
    this.refreshPending = false;
    this.refreshing = true;
    const revision = this.editRevision;
    try {
      const library = await firstValueFrom(this.api.state());
      if (this.editing() || revision !== this.editRevision) {
        this.refreshPending = true;
        return;
      }
      if (this.refreshPending) return;
      const previous = this.snapshot();
      this.snapshot.set(library);
      if (library.undo !== previous.undo || library.excluded.join(',') !== previous.excluded.join(',') ||
          (library.excluded_equivalents ?? []).join(',') !== (previous.excluded_equivalents ?? []).join(',')) {
        if (library.undo !== previous.undo) this.notice.set('');
        const excluded = new Set(library.excluded);
        const flags = (state: Library) => JSON.stringify(state.entries.map(entry =>
          [titleKey(entry.title), entry.status, entry.loved, entry.tonight],
        ));
        this.changes.next({
          kind: 'sync',
          refreshDeck: flags(library) !== flags(previous) || previous.excluded.some(key => !excluded.has(key)),
        });
      }
    } catch {
      // Keep the last confirmed library; the next focus or broadcast can retry.
    } finally {
      this.refreshing = false;
      if (this.refreshPending && !this.editing()) void this.refresh();
    }
  }

  async act(title: Title, choice: Choice) {
    if (!this.ready() || this.editing()) return false;
    this.editing.set(true);
    this.editRevision++;
    this.editError.set('');
    try {
      const previous = this.snapshot().undo;
      const library = await firstValueFrom(this.api.act(title, choice));
      this.snapshot.set(library);
      this.notice.set(`${FEEDBACK[choice]} · ${title.name}`);
      this.changes.next({ kind: 'edit', choice, token: library.undo });
      if (library.undo !== previous) this.channel?.postMessage('changed');
      return true;
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not save that change. Try again.'));
      return false;
    } finally {
      this.editing.set(false);
      if (this.refreshPending) void this.refresh();
    }
  }

  async undo() {
    const token = this.snapshot().undo;
    if (!token || this.editing()) return;
    this.editing.set(true);
    this.editRevision++;
    this.editError.set('');
    try {
      this.snapshot.set(await firstValueFrom(this.api.undo(token)));
      this.notice.set('Last change undone');
      this.changes.next({ kind: 'undo', token });
      this.channel?.postMessage('changed');
    } catch (error) {
      this.editError.set(errorMessage(error, 'Could not undo that change.'));
      this.refreshPending = true;
    } finally {
      this.editing.set(false);
      if (this.refreshPending) void this.refresh();
    }
  }
}
