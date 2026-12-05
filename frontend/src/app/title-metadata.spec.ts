import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Title } from './cinema-api';
import { TitleMetadata } from './title-metadata';

const base: Title = {
  id: 1, type: 'movie', name: 'Film', original: '', year: '2001', poster: null, backdrop: null, overview: '',
  vote_average: 7.84, vote_count: 31234, genre_names: ['Drama', 'Comedy', 'Crime'],
};

describe('TitleMetadata', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] }));

  function render(title: Partial<Title>, inputs: Record<string, boolean> = {}) {
    const fixture = TestBed.createComponent(TitleMetadata);
    fixture.componentRef.setInput('title', { ...base, ...title });
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const parts = (element: HTMLElement) => [...element.querySelector('.rating')!.children].map(part => part.textContent!.trim());

  it('renders a concise source-labelled score with a full spoken label', () => {
    const element = render({});
    expect(parts(element)).toEqual(['★', '7.8', '/10', 'TMDB', '31.2K votes']);
    expect(element.querySelector('.rating')?.getAttribute('aria-label')).toBe('TMDB rating 7.8 out of 10 from 31,234 votes');
    expect([...element.querySelectorAll('.genre-chips li')].map(li => li.textContent)).toEqual(['Drama', 'Comedy', 'Crime']);
  });

  it('drops the vote count and extra genres when compact, and honours the show flags', () => {
    expect(parts(render({}, { compact: true }))).toEqual(['★', '7.8', '/10', 'TMDB']);
    expect(render({}, { compact: true }).querySelectorAll('.genre-chips li').length).toBe(2);
    expect(render({}, { showRating: false }).querySelector('.rating')).toBeNull();
    expect(render({}, { showGenres: false }).querySelector('.genre-chips')).toBeNull();
  });

  it('shows no score for unrated titles instead of a fake zero', () => {
    expect(render({ vote_average: 0, vote_count: 2 }).querySelector('.rating')).toBeNull();
    expect(render({ vote_average: 6, vote_count: 0 }).querySelector('.rating')).toBeNull();
    expect(parts(render({ vote_average: 6, vote_count: 1 }))).toContain('1 vote');
  });
});
