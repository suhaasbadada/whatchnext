import { DecimalPipe } from '@angular/common';
import { Component, input } from '@angular/core';
import { Title } from './cinema-api';

@Component({
  selector: 'app-title-metadata',
  imports: [DecimalPipe],
  template: `
    @let item = title();
    @if (item.vote_count && item.vote_average != null) {
      <div class="community-score">
        <span class="score-star" aria-hidden="true">★</span>
        <span>{{ compact() ? 'TMDB' : 'TMDB community' }}</span>
        <strong>{{ item.vote_average | number:'1.1-1' }}/10</strong>
        <span>({{ item.vote_count | number }} {{ item.vote_count === 1 ? 'vote' : 'votes' }})</span>
      </div>
    }
    @if (showGenres() && item.genre_names?.length) {
      <ul class="genre-chips" aria-label="Genres">
        @for (genre of compact() ? item.genre_names?.slice(0, 2) : item.genre_names; track genre) {
          <li>{{ genre }}</li>
        }
      </ul>
    }
  `,
  host: { '[class.metadata-compact]': 'compact()' },
})
export class TitleMetadata {
  readonly title = input.required<Title>();
  readonly compact = input(false);
  readonly showGenres = input(true);
}
