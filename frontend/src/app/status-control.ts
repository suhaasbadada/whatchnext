import { Component, ElementRef, inject, input, output } from '@angular/core';
import { Icon, IconName } from './icon';

export interface StatusOption<T extends string> { value: T; label: string; short?: string; icon: IconName }

const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/**
 * A segmented status picker. The pressed segment always mirrors the persisted `value`;
 * a requested change is shown as `pending` until the parent confirms or drops it.
 */
@Component({
  selector: 'app-status-control',
  imports: [Icon],
  template: `
    <div class="segmented" role="group" [attr.aria-label]="label()" [attr.aria-busy]="pending() ? 'true' : null"
      (keydown)="move($event)">
      @for (option of options(); track option.value) {
        <button type="button" class="segment" [attr.data-status]="option.value"
          [attr.aria-pressed]="value() === option.value" [class.pending]="pending() === option.value"
          [attr.aria-disabled]="disabled() ? 'true' : null" [tabIndex]="option.value === (value() ?? options()[0].value) ? 0 : -1"
          [attr.aria-label]="option.short ? option.label : null" [title]="option.label" (click)="choose(option.value)">
          <app-icon [name]="option.icon" [filled]="option.icon === 'play'" />
          <span class="segment-label">{{ option.short ?? option.label }}</span>
        </button>
      }
    </div>
  `,
})
export class StatusControl<T extends string> {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly label = input.required<string>();
  readonly options = input.required<StatusOption<T>[]>();
  readonly value = input.required<T | null>();
  readonly pending = input<T | null>(null);
  readonly disabled = input(false);
  readonly changed = output<T>();

  protected choose(value: T) {
    if (!this.disabled() && !this.pending() && value !== this.value()) this.changed.emit(value);
  }

  protected move(event: KeyboardEvent) {
    const buttons = [...this.host.querySelectorAll<HTMLButtonElement>('.segment')];
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number | null = null;
    if (event.key in STEPS) next = (current + STEPS[event.key] + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next == null || current < 0) return;
    event.preventDefault();
    buttons[next].focus();
  }
}
