import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';
import type { AddAgentDialogComponent } from './add-agent-dialog.component';
import type { DiscDialogsComponent } from './disc-dialogs.component';
import { CharacterTabComponent } from './character-tab.component';

// CC-48 (slice 4.8a): Escape closes the first open entry of an ordered list and Enter confirms in its own method.
// The order and the Enter targets are the ones the former else-if chains had. Since step 4 the confirm, Add Agent,
// disc picker, disc form and Compare dialogs are native <dialog>s that close themselves on Esc, and keys pressed
// inside a native dialog are left to it where it acts. Loadouts (a div) is in the list.
describe('CharacterTabComponent keyboard shortcuts', () => {
  let component: CharacterTabComponent;
  let addAgent: AddAgentDialogComponent;
  let discs: DiscDialogsComponent;
  let http: HttpTestingController;

  const press = (key: string, shiftKey = false, repeat = false) => {
    const event = new KeyboardEvent('keydown', { key, shiftKey, repeat, cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // A key pressed on an element inside a <dialog>; it bubbles to the window listener with that element as target
  const pressIn = (tag: string, key: string) => {
    const dialog = document.body.appendChild(document.createElement('dialog'));
    const target = dialog.appendChild(document.createElement(tag));
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    dialog.remove();
    return event.defaultPrevented;
  };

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
    // Rendered (slice 4.10d): the Add Agent and disc dialogs the handler reads and calls are child components, which exist
    // once the view does; the host listeners are registered when the component is created
    const fixture = TestBed.createComponent(CharacterTabComponent);
    fixture.detectChanges();
    component = fixture.componentInstance;
    addAgent = component.addAgentDialog();
    discs = component.discDialogs();
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('closes one open modal per Escape, in the fixed priority order', () => {
    const closed: string[] = [];
    // Each close method is replaced by one that records the call and clears its flag
    const closer = (flag: 'showConfirmDialog') => () => {
      closed.push(flag);
      component[flag] = false;
    };
    const closeConfirm = vi.spyOn(component, 'closeConfirmDialog').mockImplementation(closer('showConfirmDialog'));
    const closeAddAgent = vi.spyOn(addAgent, 'closeAddAgentModal').mockImplementation(() => {
      closed.push('showAddAgentModal');
      addAgent.showAddAgentModal = false;
    });
    const closeCompare = vi.spyOn(discs, 'closeCompareModal').mockImplementation(() => {
      closed.push('showCompareModal');
      discs.showCompareModal = false;
    });
    vi.spyOn(discs, 'closeLoadoutsModal').mockImplementation(() => {
      closed.push('showLoadoutsModal');
      discs.showLoadoutsModal = false;
    });
    component.showConfirmDialog = true;
    addAgent.showAddAgentModal = true;
    discs.showCompareModal = true;
    discs.showLoadoutsModal = true;
    component.showWEnginePicker = true;

    expect(press('Escape')).toBe(true);
    expect(closed).toEqual(['showLoadoutsModal']);
    expect(component.showWEnginePicker).toBe(true);

    expect(press('Escape')).toBe(true);
    expect(component.showWEnginePicker).toBe(false);
    // the confirm, Add Agent and Compare dialogs close themselves (native dialogs), so the list leaves them alone
    expect(press('Escape')).toBe(false);
    expect(closeConfirm).not.toHaveBeenCalled();
    expect(closeAddAgent).not.toHaveBeenCalled();
    expect(closeCompare).not.toHaveBeenCalled();
    expect(component.showConfirmDialog).toBe(true);
    expect(addAgent.showAddAgentModal).toBe(true);
  });

  it('leaves Loadouts open on an Escape from outside an open native dialog over it, and on that key held down', () => {
    const close = vi.spyOn(discs, 'closeLoadoutsModal');
    discs.showLoadoutsModal = true;
    discs.showDiscPicker = true;
    // the picker as a native dialog; the key event comes from the body (focus fell out of the dialog)
    const dialog = document.body.appendChild(document.createElement('dialog'));
    dialog.setAttribute('open', '');
    try {
      expect(press('Escape')).toBe(false);
      expect(close).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
    // the browser closed the picker; the held key's repeats must not close Loadouts under it
    expect(press('Escape', false, true)).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(press('Escape')).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape pressed inside a native dialog to the dialog', () => {
    component.showWEnginePicker = true;
    expect(pressIn('button', 'Escape')).toBe(false);
    expect(component.showWEnginePicker).toBe(true);
    expect(press('Escape')).toBe(true);
    expect(component.showWEnginePicker).toBe(false);
  });

  it('leaves Enter on a focused control inside a native dialog to that control', () => {
    const confirm = vi.spyOn(component, 'confirmAction').mockImplementation(() => undefined);
    component.showConfirmDialog = true;
    for (const tag of ['button', 'select', 'textarea']) expect(pressIn(tag, 'Enter')).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    // elsewhere in the dialog Enter still confirms
    expect(pressIn('p', 'Enter')).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('confirms with Enter in the confirm dialog first, then Add Agent with a choice, then the disc form', () => {
    const confirm = vi.spyOn(component, 'confirmAction').mockImplementation(() => undefined);
    const add = vi.spyOn(addAgent, 'addAgentBuild').mockImplementation(() => Promise.resolve());
    const save = vi.spyOn(discs, 'createAndEquipDisc').mockImplementation(() => Promise.resolve());

    expect(press('Enter')).toBe(false);

    component.showConfirmDialog = true;
    addAgent.showAddAgentModal = true;
    discs.showDiscForm = true;
    expect(press('Enter', true)).toBe(false);
    expect(press('Enter')).toBe(true);
    expect([confirm.mock.calls.length, add.mock.calls.length, save.mock.calls.length]).toEqual([1, 0, 0]);

    component.showConfirmDialog = false;
    // Add Agent without a chosen agent does not take Enter; the disc form does
    expect(press('Enter')).toBe(true);
    expect([confirm.mock.calls.length, add.mock.calls.length, save.mock.calls.length]).toEqual([1, 0, 1]);

    // the handler only checks that an agent is chosen; addAgentBuild is mocked, so an empty object is enough
    addAgent.selectedAgentForAdd = {} as AddAgentDialogComponent['selectedAgentForAdd'];
    expect(press('Enter')).toBe(true);
    expect([confirm.mock.calls.length, add.mock.calls.length, save.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it('moves focus along the tab list with arrows, Home and End, and leaves modified keys to the browser', () => {
    const list = document.body.appendChild(document.createElement('div'));
    const tabs = ['builds', 'upgrade-plans', 'optimizer'].map((id) => {
      const tab = list.appendChild(document.createElement('button'));
      tab.id = `${id}-tab`;
      tab.setAttribute('role', 'tab');
      return tab;
    });
    list.addEventListener('keydown', (event) => component.onTabListKeydown(event));
    const keyOn = (tab: HTMLElement, key: string, altKey = false) => {
      const event = new KeyboardEvent('keydown', { key, altKey, bubbles: true, cancelable: true });
      tab.dispatchEvent(event);
      return [event.defaultPrevented, document.activeElement?.id];
    };
    try {
      expect(keyOn(tabs[0], 'ArrowRight')).toEqual([true, 'upgrade-plans-tab']);
      expect(keyOn(tabs[2], 'ArrowRight')).toEqual([true, 'builds-tab']);
      expect(keyOn(tabs[0], 'ArrowLeft')).toEqual([true, 'optimizer-tab']);
      expect(keyOn(tabs[1], 'Home')).toEqual([true, 'builds-tab']);
      expect(keyOn(tabs[1], 'End')).toEqual([true, 'optimizer-tab']);
      expect(keyOn(tabs[1], 'ArrowDown')).toEqual([false, 'optimizer-tab']);
      // Alt+Left is the browser's Back
      expect(keyOn(tabs[1], 'ArrowLeft', true)).toEqual([false, 'optimizer-tab']);
    } finally {
      list.remove();
    }
  });

  it('ignores an auto-repeated Enter, so a held key cannot save the disc form it just opened', () => {
    const save = vi.spyOn(discs, 'createAndEquipDisc').mockImplementation(() => Promise.resolve());
    discs.showDiscForm = true;
    expect(press('Enter', false, true)).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(press('Enter')).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
