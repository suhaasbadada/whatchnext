import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export type ReadingStatus = 'to_read' | 'reading' | 'read';
export interface Book {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  cover: number | null;
}
export interface ReadingEntry { book: Book; status: ReadingStatus }
export interface NextRead { author: string | null; subject?: string; books: Book[]; next_page: number | null; undo: string | null }
export type ReadingChoice = ReadingStatus | 'pass';
export interface ReadingDecision {
  entries: ReadingEntry[];
  excluded: string[];
  undo: string | null;
  restored?: Book;
}

@Injectable({ providedIn: 'root' })
export class BookApi {
  private readonly http = inject(HttpClient);

  search(q: string) { return this.http.get<Book[]>('/api/books/search', { params: { q } }); }
  shelf() { return this.http.get<ReadingEntry[]>('/api/books/shelf'); }
  edit(book: Book, status: ReadingStatus | 'remove') {
    return this.http.post<ReadingEntry[]>('/api/books/shelf', { book, status });
  }
  next(page: number) { return this.http.get<NextRead>('/api/books/next', { params: { page } }); }
  deckState() { return this.http.get<ReadingDecision>('/api/books/deck/state'); }
  decide(book: Book, choice: ReadingChoice) {
    return this.http.post<ReadingDecision>('/api/books/deck/action', { book, choice });
  }
  undo(token: string) { return this.http.post<ReadingDecision>('/api/books/deck/undo', { token }); }
}
