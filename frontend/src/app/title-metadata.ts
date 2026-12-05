import { DecimalPipe } from '@angular/common';
import { Component, computed, input } from '@angular/core';
import { Title } from './cinema-api';

const VOTES = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const EXACT = new Intl.NumberFormat('en');

@Component({
  selector: 'app-title-metadata',
  imports: [DecimalPipe],
  template: `
    @let item = title();
    @if (showRating() && rated()) {
      <span class="rating" role="img" [attr.aria-label]="ratingLabel()" [title]="ratingLabel()">
        <span class="rating-star" aria-hidden="true">★</span><strong>{{ item.vote_average | number:'1.1-1' }}</strong><span
          class="rating-scale">/10</span>
        <span class="rating-source">TMDB</span>
        @if (!compact()) { <span class="rating-votes">{{ votes() }}</span> }
      </span>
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
  readonly showRating = input(true);
  readonly showGenres = input(true);
  /** TMDB reports 0.0 for titles whose few votes never produced an average; that is not a score. */
  protected readonly rated = computed(() => !!this.title().vote_count && (this.title().vote_average ?? 0) > 0);
  protected readonly votes = computed(() => {
    const count = this.title().vote_count ?? 0;
    return `${VOTES.format(count)} ${count === 1 ? 'vote' : 'votes'}`;
  });
  protected readonly ratingLabel = computed(() => {
    const { vote_average: score, vote_count: count } = this.title();
    if (!count || score == null) return '';
    return `TMDB rating ${score.toFixed(1)} out of 10 from ${EXACT.format(count)} ${count === 1 ? 'vote' : 'votes'}`;
  });
}
