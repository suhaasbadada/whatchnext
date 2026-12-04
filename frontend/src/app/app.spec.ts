import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();
  });

  it('opens on quick logging and discovery with an empty local library', async () => {
    const fixture = TestBed.createComponent(App);
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/state').flush({ entries: [], excluded: [], undo: null });
    await Promise.resolve();
    http.expectOne('/api/showing?region=US&page=1').flush({ items: [], next_page: null });
    http.expectOne('/api/providers?region=US').flush([]);
    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('Log a title.');
    expect(compiled.querySelector('#showing-title')?.textContent).toContain('Now showing.');
    http.verify();
  });
});
