import { Directive, ElementRef, OnDestroy, afterNextRender, inject, output } from '@angular/core';

/**
 * Turns an `@if`-rendered `<dialog class="modal-overlay">` into a native modal (MOB-09, slice 4.8a): it calls
 * `showModal()` once the element is in the page, so the browser puts it in the top layer, makes the page behind
 * inert, moves focus in, closes it on Esc, and returns focus to the opener on close (the `InfoDialogComponent`
 * pattern). The component's own open flag stays the source of truth: a close the browser starts (Esc) is reported
 * through `dismissed`, and the component then drops the element as before, so the `animate.leave` fade still runs.
 */
@Directive({
  selector: 'dialog[appModalDialog]',
  host: { '(close)': 'onClose()' },
})
export class ModalDialogDirective implements OnDestroy {
  /** The browser closed the dialog by itself (Esc); the component should clear its open flag. */
  readonly dismissed = output<void>();

  private readonly dialog: HTMLDialogElement = inject<ElementRef<HTMLDialogElement>>(ElementRef).nativeElement;
  private destroyed = false;

  constructor() {
    // showModal() needs the element in the document, which it is only after the @if block has rendered
    afterNextRender(() => {
      if (this.destroyed || this.dialog.open) return;
      // The attribute fallback covers environments without the API (jsdom in tests)
      if (typeof this.dialog.showModal === 'function') this.dialog.showModal();
      else this.dialog.setAttribute('open', '');
    });
  }

  protected onClose(): void {
    if (!this.destroyed) this.dismissed.emit();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    // Closing here (not at the element's removal, which animate.leave delays) leaves the top layer and returns
    // focus to the opener at once; the element's own CSS keeps it visible for the leave fade.
    if (this.dialog.open && typeof this.dialog.close === 'function') this.dialog.close();
  }
}
