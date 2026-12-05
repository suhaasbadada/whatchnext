import { Component, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { CinemaState } from './cinema-state';
import { Icon } from './icon';
import { LibraryView } from './features/library-view';
import { NowShowing } from './features/now-showing';
import { QuickLog } from './features/quick-log';
import { BooksView } from './features/books-view';

@Component({
  selector: 'app-root',
  imports: [Icon, QuickLog, NowShowing, LibraryView, BooksView, NgTemplateOutlet],
  providers: [CinemaState],
  templateUrl: './app.html',
})
export class App {
  protected readonly state = inject(CinemaState);

  constructor() {
    void this.state.initialize();
  }
}
