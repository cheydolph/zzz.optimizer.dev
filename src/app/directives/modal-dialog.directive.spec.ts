import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalDialogDirective } from './modal-dialog.directive';

// jsdom has no showModal() or close(): these specs cover the Angular side (when the directive opens and closes the
// element, and when it reports a dismissal). The real top layer, Esc, inertness and focus return are covered in the
// browser by the slice 4.8a keyboard test.
@Component({
  imports: [ModalDialogDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (first()) {
      <dialog id="first" appModalDialog (dismissed)="dismissedCount = dismissedCount + 1"></dialog>
    }
    @if (second()) {
      <dialog id="second" appModalDialog></dialog>
    }
  `,
})
class HostComponent {
  readonly first = signal(false);
  readonly second = signal(false);
  dismissedCount = 0;
}

describe('ModalDialogDirective', () => {
  const calls: string[] = [];
  const restore: (() => void)[] = [];

  // Stub the dialog API on the prototype, as a browser would have it; each call is recorded with the element's id
  const stubApi = () => {
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
    for (const name of ['showModal', 'close']) {
      const had = Object.hasOwn(proto, name);
      const before = proto[name];
      proto[name] = function (this: HTMLDialogElement) {
        calls.push(`${name} ${this.id}`);
        if (name === 'showModal') this.setAttribute('open', '');
        else this.removeAttribute('open');
      };
      restore.push(() => {
        if (had) proto[name] = before;
        else delete proto[name];
      });
    }
  };

  beforeEach(() => {
    calls.length = 0;
  });

  afterEach(() => {
    for (const r of restore.splice(0)) r();
  });

  it('falls back to the open attribute where the dialog API is missing (jsdom)', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.first.set(true);
    fixture.detectChanges();
    expect((fixture.nativeElement.querySelector('#first') as HTMLDialogElement).hasAttribute('open')).toBe(true);
  });

  it('opens the dialog once after it renders, and closes it when the host drops it', () => {
    stubApi();
    const fixture = TestBed.createComponent(HostComponent);
    const host = fixture.componentInstance;
    host.first.set(true);
    fixture.detectChanges();
    expect(calls).toEqual(['showModal first']);
    fixture.detectChanges();
    expect(calls).toEqual(['showModal first']);

    host.first.set(false);
    fixture.detectChanges();
    expect(calls).toEqual(['showModal first', 'close first']);
    // the close the directive makes itself is not reported back as a dismissal
    expect(host.dismissedCount).toBe(0);
  });

  it('reports a close the browser makes (Esc) once', () => {
    stubApi();
    const fixture = TestBed.createComponent(HostComponent);
    const host = fixture.componentInstance;
    host.first.set(true);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('#first') as HTMLDialogElement;
    el.close();
    el.dispatchEvent(new Event('close'));
    expect(host.dismissedCount).toBe(1);
  });

  it('does not report a close event that arrives after the host dropped the dialog', () => {
    stubApi();
    const fixture = TestBed.createComponent(HostComponent);
    const host = fixture.componentInstance;
    host.first.set(true);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('#first') as HTMLDialogElement;
    host.first.set(false);
    fixture.detectChanges();
    el.dispatchEvent(new Event('close'));
    expect(host.dismissedCount).toBe(0);
  });

  it('closes the dialog that goes before opening the one that comes, when both change in one pass', () => {
    stubApi();
    const fixture = TestBed.createComponent(HostComponent);
    const host = fixture.componentInstance;
    host.first.set(true);
    fixture.detectChanges();
    calls.length = 0;
    // a swap: the second dialog's showModal() then records the opener focus that the first close() restored
    host.first.set(false);
    host.second.set(true);
    fixture.detectChanges();
    expect(calls).toEqual(['close first', 'showModal second']);
  });
});
