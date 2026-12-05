import { Component, input, signal } from '@angular/core';

@Component({
  selector: 'app-book-cover',
  template: `
    @if (cover(); as id) {
      @if (failed() !== id) {
        <img [src]="'https://covers.openlibrary.org/b/id/' + id + '-M.jpg?default=false'"
          alt="" loading="lazy" (error)="failed.set(id)">
      }
    }
    @if (!cover() || failed() === cover()) { <span class="book-cover-fallback" aria-hidden="true">{{ title() || '▤' }}</span> }
  `,
})
export class BookCover {
  readonly cover = input.required<number | null>();
  readonly title = input('');
  protected readonly failed = signal<number | null>(null);
}
