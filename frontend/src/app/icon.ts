import { Component, input } from '@angular/core';

const PATHS = {
  check: 'M4.5 12.5 9.5 17.5 19.5 6.5',
  play: 'M8 5.8v12.4L18 12z',
  bookmark: 'M7 4.5h10v15l-5-3.6-5 3.6z',
  book: 'M3.5 6.2c2.9-1.3 5.7-1.2 8.5.6 2.8-1.8 5.6-1.9 8.5-.6v12.3c-2.9-1.2-5.7-1.1-8.5.7-2.8-1.8-5.6-1.9-8.5-.7zM12 6.8v12.4',
  film: 'M4.5 4.5h15v15h-15zM8.5 4.5v15M15.5 4.5v15M4.5 9.5h4M4.5 14.5h4M15.5 9.5h4M15.5 14.5h4',
  tv: 'M3.5 7.5h17v11h-17zM8.5 3.5 12 7.3l3.5-3.8',
  heart: 'M12 19.5s-7.5-4.4-7.5-9.6A4.1 4.1 0 0 1 12 7.6a4.1 4.1 0 0 1 7.5 2.3c0 5.2-7.5 9.6-7.5 9.6z',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  undo: 'M9 7.5 5 11.5l4 4M5.5 11.5H14a5 5 0 0 1 0 10h-2',
  search: 'M10.8 4.5a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6zM15.5 15.5l4.5 4.5',
  external: 'M14 4.5h5.5V10M19.5 4.5 11 13M17 14v5.5H4.5V7H10',
  remove: 'M5.5 7.5h13M9.5 7.5V5h5v2.5M7.5 7.5l.8 12h7.4l.8-12',
  moon: 'M19 14.6A7.6 7.6 0 0 1 9.4 5a7.6 7.6 0 1 0 9.6 9.6z',
};
export type IconName = keyof typeof PATHS;

@Component({
  selector: 'app-icon',
  template: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path [attr.d]="paths[name()]" /></svg>`,
  host: { class: 'icon', '[class.filled]': 'filled()' },
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly filled = input(false);
  protected readonly paths = PATHS;
}

/** The color-coded Movie / TV marker. Its name is announced once; the legend explains the colors. */
@Component({
  selector: 'app-type-mark',
  imports: [Icon],
  template: `<app-icon [name]="type() === 'tv' ? 'tv' : 'film'" />`,
  host: {
    class: 'type-mark', role: 'img', '[attr.data-type]': 'type()',
    '[attr.aria-label]': 'name()', '[attr.title]': 'name()',
  },
})
export class TypeMark {
  readonly type = input.required<'movie' | 'tv'>();
  protected name() { return this.type() === 'tv' ? 'TV series' : 'Movie'; }
}
