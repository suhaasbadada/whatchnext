import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export type MediaType = 'movie' | 'tv';
export type Status = 'watched' | 'watching' | 'watchlist';
export type Choice = Status | 'love' | 'remove' | 'skip' | 'save' | 'tonight' | 'unshortlist';

export interface Title {
  id: number;
  type: MediaType;
  name: string;
  original: string;
  year: string;
  poster: string | null;
  backdrop: string | null;
  overview: string;
  genres?: number[];
  genre_names?: string[];
  vote_average?: number | null;
  vote_count?: number | null;
  equivalence_keys?: string[];
}

export interface Entry {
  title: Title;
  status: Status | null;
  loved: boolean;
  tonight: boolean;
}

export interface Library {
  entries: Entry[];
  excluded: string[];
  excluded_equivalents?: string[];
  undo: string | null;
}

export type ContentMix = 'auto' | 'indian' | 'global';
export interface Pick { title: Title; reason: string; origin?: 'IN' | null; original_language?: string | null }
export interface Deck { items: Pick[]; next_page: number | null }
export interface Provider { id: number; name: string }
export interface Availability { link: string | null; groups: { label: string; names: string[] }[] }

export const titleKey = (title: Title) => `${title.type}:${title.id}`;
export function deckExclusion(library: Library) {
  const ids = new Set([...library.excluded, ...library.entries.map(entry => titleKey(entry.title))]);
  const equivalents = new Set(library.excluded_equivalents);
  return (title: Title) => ids.has(titleKey(title)) ||
    (title.equivalence_keys ?? []).some(key => equivalents.has(key));
}
export const image = (path: string | null, size = 'w342') =>
  path && /^\/[\w.-]+$/.test(path) ? `https://image.tmdb.org/t/p/${size}${path}` : null;

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof HttpErrorResponse && typeof error.error?.detail === 'string'
    ? error.error.detail : fallback;
}

@Injectable({ providedIn: 'root' })
export class CinemaApi {
  private readonly http = inject(HttpClient);

  state() { return this.http.get<Library>('/api/state'); }
  enrichLibrary() { return this.http.post<{ entries: Entry[]; more: boolean }>('/api/library/metadata', {}); }
  search(q: string, kind: string, year: string) {
    return this.http.get<Title[]>('/api/search', { params: { q, ...(kind && { kind }), ...(year && { year }) } });
  }
  showing(region: string, provider: string, page: number, mix: ContentMix = 'auto') {
    return this.http.get<Deck>('/api/showing', { params: {
      region, page, ...(provider && { provider }), ...(mix !== 'auto' && { mix }),
    } });
  }
  providers(region: string) {
    return this.http.get<Provider[]>('/api/providers', { params: { region } });
  }
  availability(title: Title, region: string) {
    return this.http.get<Availability>(`/api/availability/${title.type}/${title.id}`, { params: { region } });
  }
  act(title: Title, choice: Choice) {
    return this.http.post<Library>('/api/actions', { title, choice });
  }
  undo(token: string) { return this.http.post<Library>('/api/undo', { token }); }
}
