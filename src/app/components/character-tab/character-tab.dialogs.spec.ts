import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';
import { CharacterTabComponent } from './character-tab.component';

// Slice 4.8a step 4: the character tab's modals are native <dialog>s (ModalDialogDirective). When the browser closes
// one by itself (Esc), the template's (dismissed) binding is the only thing that clears the component's open flag, so
// each binding is checked here: a rendered dialog, a native close event, the flag cleared. jsdom has no showModal();
// the directive falls back to the open attribute, and the browser keyboard test covers the real dialog.
describe('CharacterTabComponent native dialogs', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // jsdom has no IntersectionObserver; the component observes a scroll sentinel after its first render
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        {
          provide: SwUpdate,
          useValue: {
            isEnabled: false,
            versionUpdates: EMPTY,
            unrecoverable: EMPTY,
            checkForUpdate: () => Promise.resolve(false),
            activateUpdate: () => Promise.resolve(false),
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const cases = [
    { titleId: 'confirm-dialog-title', flag: 'showConfirmDialog' },
    { titleId: 'enka-import-title', flag: 'showEnkaImportModal' },
  ] as const;

  for (const { titleId, flag } of cases) {
    it(`clears ${flag} when the browser closes its dialog`, () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      const component = fixture.componentInstance;
      component[flag] = true;
      fixture.detectChanges();
      // the directive opens the dialog in afterNextRender, which runs on an application tick
      TestBed.tick();

      const dialog: HTMLDialogElement | null = fixture.nativeElement.querySelector(
        `dialog.modal-overlay[aria-labelledby="${titleId}"]`,
      );
      expect(dialog).not.toBeNull();
      expect(dialog?.hasAttribute('open')).toBe(true);

      dialog?.dispatchEvent(new Event('close'));
      expect(component[flag]).toBe(false);
    });
  }

  // The disc picker, disc form and Compare dialogs are a child component since slice 4.10d: their flags live there
  const discCases = [
    { titleId: 'disc-picker-title', flag: 'showDiscPicker' },
    { titleId: 'disc-form-title', flag: 'showDiscForm' },
    { titleId: 'compare-modal-title', flag: 'showCompareModal' },
  ] as const;

  for (const { titleId, flag } of discCases) {
    it(`clears ${flag} when the browser closes its dialog`, () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      fixture.detectChanges();
      const discs = fixture.componentInstance.discDialogs();
      discs.selectedDiscSlot = 'Drive1';
      discs.compareDiscSlot = 'Drive1';
      discs[flag] = true;
      fixture.detectChanges();
      // the directive opens the dialog in afterNextRender, which runs on an application tick
      TestBed.tick();

      const dialog: HTMLDialogElement | null = fixture.nativeElement.querySelector(
        `dialog.modal-overlay[aria-labelledby="${titleId}"]`,
      );
      expect(dialog).not.toBeNull();
      expect(dialog?.hasAttribute('open')).toBe(true);

      dialog?.dispatchEvent(new Event('close'));
      expect(discs[flag]).toBe(false);
    });
  }

  // The Share Build dialog is a child component since slice 4.10d: its flag lives there, so the tab renders first
  it('clears showShareModal when the browser closes its dialog', () => {
    const fixture = TestBed.createComponent(CharacterTabComponent);
    fixture.detectChanges();
    const share = fixture.componentInstance.shareDialog();
    share.showShareModal = true;
    fixture.detectChanges();
    // the directive opens the dialog in afterNextRender, which runs on an application tick
    TestBed.tick();

    const dialog: HTMLDialogElement | null = fixture.nativeElement.querySelector(
      'dialog.modal-overlay[aria-labelledby="share-modal-title"]',
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.hasAttribute('open')).toBe(true);

    dialog?.dispatchEvent(new Event('close'));
    expect(share.showShareModal).toBe(false);
  });

  // The Add Agent dialog is a child component since slice 4.10d: its flag lives there, so the tab renders first
  it('clears showAddAgentModal when the browser closes its dialog', () => {
    const fixture = TestBed.createComponent(CharacterTabComponent);
    fixture.detectChanges();
    const addAgent = fixture.componentInstance.addAgentDialog();
    addAgent.showAddAgentModal = true;
    fixture.detectChanges();
    // the directive opens the dialog in afterNextRender, which runs on an application tick
    TestBed.tick();

    const dialog: HTMLDialogElement | null = fixture.nativeElement.querySelector(
      'dialog.modal-overlay[aria-labelledby="add-agent-title"]',
    );
    expect(dialog).not.toBeNull();
    expect(dialog?.hasAttribute('open')).toBe(true);

    dialog?.dispatchEvent(new Event('close'));
    expect(addAgent.showAddAgentModal).toBe(false);
  });
});
