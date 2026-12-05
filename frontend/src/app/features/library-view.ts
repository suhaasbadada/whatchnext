import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { CinemaApi, Entry, Status, image, titleKey } from '../cinema-api';
import { CinemaState } from '../cinema-state';
import { Icon, TypeMark } from '../icon';
import { StatusControl, StatusOption } from '../status-control';
import { TitleMetadata } from '../title-metadata';

type LibraryFilter = Status | 'all';
export const CINEMA_STATUSES: StatusOption<Status>[] = [
  { value: 'watched', label: 'Watched', icon: 'check' },
  { value: 'watching', label: 'Watching', icon: 'play' },
  { value: 'watchlist', label: 'Watchlist', icon: 'bookmark' },
];

@Component({
  selector: 'app-library-view',
  imports: [Icon, NgTemplateOutlet, StatusControl, TitleMetadata, TypeMark],
  templateUrl: './library-view.html',
})
export class LibraryView {
  private readonly api = inject(CinemaApi);
  protected readonly state = inject(CinemaState);
  protected readonly image = image;
  protected readonly key = titleKey;
  protected readonly statusOptions = CINEMA_STATUSES;
  protected readonly pending = signal<{ key: string; status: Status } | null>(null);
  protected readonly filter = signal<LibraryFilter>('all');
  protected readonly filters: { value: LibraryFilter; label: string }[] = [
    { value: 'all', label: 'All' }, { value: 'watched', label: 'Watched' },
    { value: 'watching', label: 'Watching' }, { value: 'watchlist', label: 'Watchlist' },
  ];
  protected readonly entries = computed(() =>
    this.state.library().entries.filter(entry => entry.status && (this.filter() === 'all' || entry.status === this.filter())),
  );
  protected readonly watchedCount = computed(() =>
    this.state.library().entries.filter(entry => entry.status === 'watched').length,
  );
  protected readonly counts = computed(() => {
    const counts = { all: 0, watched: 0, watching: 0, watchlist: 0 };
    for (const entry of this.state.library().entries) {
      if (!entry.status) continue;
      counts.all++;
      counts[entry.status]++;
    }
    return counts;
  });
  protected readonly metadataBusy = signal(false);
  protected readonly moreMetadata = signal(false);

  constructor() {
    effect(() => {
      if (this.state.ready() && this.state.panel() === 'library') {
        untracked(() => void this.loadLibraryMetadata());
      }
    });
  }

  protected async loadLibraryMetadata() {
    if (this.metadataBusy() || !this.state.library().entries.some(({ title, status }) =>
      status && (title.vote_count == null || (title.vote_count > 0 && title.vote_average == null)),
    )) return;
    this.metadataBusy.set(true);
    this.moreMetadata.set(false);
    try {
      for (let batch = 0; batch < 3 && this.state.panel() === 'library'; batch++) {
        const { entries, more } = await firstValueFrom(this.api.enrichLibrary());
        this.state.updateMetadata(entries);
        this.moreMetadata.set(more);
        if (!more) break;
      }
    } catch {
      this.moreMetadata.set(true);
    } finally {
      this.metadataBusy.set(false);
    }
  }

  protected pendingFor(entry: Entry) {
    const pending = this.pending();
    return pending?.key === titleKey(entry.title) ? pending.status : null;
  }

  /** The control keeps showing the persisted status; a failed save simply clears the pending marker. */
  protected async changeStatus(entry: Entry, status: Status) {
    if (entry.status === status || this.pending() || this.state.editing()) return;
    this.pending.set({ key: titleKey(entry.title), status });
    try {
      await this.state.act(entry.title, status);
    } finally {
      this.pending.set(null);
    }
  }
}
