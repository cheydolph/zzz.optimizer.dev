import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ChangeDetectorRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';

import type { AgentBuild } from '../services/build.service';
import { NotificationService } from '../services/notification.service';
import { AppComponent } from '../app.component';
import { CharacterTabComponent } from './character-tab/character-tab.component';
import { NavigationComponent } from './navigation/navigation.component';
import { NotificationComponent } from './notification/notification.component';
import { UpdateNotificationComponent } from './update-notification/update-notification.component';
import { UpgradePlansComponent } from './upgrade-plans/upgrade-plans.component';

/**
 * Accessible names, states and announcements added in slice 4.8b: close buttons, the confirmation
 * buttons named by their text, pressed and expanded states, the disc on/off checkbox, the
 * navigation icons and What's New dot (MOB-20), and the live regions (MOB-18).
 */
describe('Accessible names and states', () => {
  let httpMock: HttpTestingController;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // jsdom has no IntersectionObserver; the character tab observes a scroll sentinel after its first render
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
    httpMock = TestBed.inject(HttpTestingController);
  });

  function flushPendingRequests(): void {
    for (const req of httpMock.match(() => true)) {
      req.flush({}, { status: 404, statusText: 'Not Found' });
    }
  }

  afterEach(() => {
    flushPendingRequests();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem('last_viewed_version');
  });

  function render<T>(fixture: ComponentFixture<T>): HTMLElement {
    fixture.detectChanges();
    flushPendingRequests();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /** Marks an OnPush component for check and renders it again. */
  function refresh<T>(fixture: ComponentFixture<T>): void {
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();
  }

  /** A build with one disc in Drive1, enough for the build panel to render. */
  function testBuild(mindscapeLevel: number, wEngineRefinement: number): AgentBuild {
    // Only the fields the build panel reads
    return {
      id: 'build-1',
      agentId: '1601',
      name: 'Test',
      element: 'Fire',
      specialty: 'Attack',
      level: 60,
      mindscapeLevel,
      wEngineRefinement,
      equippedWEngine: {
        id: 'w1',
        name: 'Test Engine',
        rarity: 'S',
        specialty: 'Attack',
        baseAtk: 700,
        subStat: { type: 'ATK_Percent', value: 30 },
        effect: { name: 'Effect', description: 'Text', properties: [] },
      },
      equippedDiscs: {
        Drive1: {
          uid: 'disc-1',
          slot: 'Drive1',
          set: 'Test Set',
          rarity: 'S',
          level: 15,
          lock: false,
          mainStat: { type: 'HP', value: 2200 },
          subStats: [{ type: 'CRIT_Rate', value: 2.4, rolls: 1 }],
        },
      },
      calculatedStats: {},
      score: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as AgentBuild;
  }

  describe('CharacterTabComponent', () => {
    let fixture: ComponentFixture<CharacterTabComponent>;
    let tab: CharacterTabComponent;
    let el: HTMLElement;

    beforeEach(() => {
      fixture = TestBed.createComponent(CharacterTabComponent);
      el = render(fixture);
      tab = fixture.componentInstance;
    });

    const pressed = (selector: string) =>
      Array.from(el.querySelectorAll(selector)).map((b) => b.getAttribute('aria-pressed'));

    it('marks every mindscape level up to the build level as pressed', () => {
      tab.selectedBuild = testBuild(2, 1);
      refresh(fixture);
      expect(pressed('.mindscape-btn')).toEqual(['true', 'true', 'false', 'false', 'false', 'false']);
    });

    it('opens the Mindscape Cinema hint from a button named by the heading text', () => {
      tab.selectedBuild = testBuild(0, 1);
      refresh(fixture);
      const button = el.querySelector<HTMLButtonElement>('.mindscape-section h3 button');
      expect(button?.textContent?.trim()).toBe('Mindscape Cinema?');
      expect(button?.querySelector('.build-type-info')?.getAttribute('aria-hidden')).toBe('true');
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(el.querySelector('.mindscape-section .build-type-hint')).toBeNull();
      button?.click();
      fixture.detectChanges();
      expect(button?.getAttribute('aria-expanded')).toBe('true');
      expect(el.querySelector('.mindscape-section .build-type-hint')?.textContent?.trim()).toBe(
        'Agent duplication level (constellations/eidolons)',
      );
    });

    it('marks the current W-Engine refinement as pressed, inside a named group', () => {
      tab.selectedBuild = testBuild(0, 3);
      refresh(fixture);
      expect(pressed('.refinement-btn')).toEqual(['false', 'false', 'true', 'false', 'false']);
      const group = el.querySelector('.refinement-buttons');
      expect(group?.getAttribute('role')).toBe('group');
      expect(el.querySelector(`#${group?.getAttribute('aria-labelledby')}`)?.textContent?.trim()).toBe(
        'Refinement (Copies)',
      );
    });

    it('names the disc on/off checkbox after its drive', () => {
      tab.selectedBuild = testBuild(0, 1);
      refresh(fixture);
      const box = el.querySelector('.disc-enable-checkbox input');
      expect(box?.getAttribute('aria-label')).toBe('Enable Drive 1 disc');
    });

    it('names the confirmation buttons by their visible text', () => {
      tab.showConfirmation('Delete Build', 'Sure?', () => {}, 'Delete');
      refresh(fixture);
      const buttons = Array.from(
        el.querySelectorAll('dialog[aria-labelledby="confirm-dialog-title"] .modal-actions button'),
      );
      expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Delete']);
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([null, null]);
      expect(
        el.querySelector('dialog[aria-labelledby="confirm-dialog-title"] .close-btn')?.getAttribute('aria-label'),
      ).toBe('Close');
    });

    it('names the Enka close button "Close Enka"', () => {
      tab.showEnkaImportModal = true;
      refresh(fixture);
      expect(el.querySelector('.enka-import-modal .modal-close-btn')?.getAttribute('aria-label')).toBe('Close Enka');
    });

    it('reports whether the recent UID list is open', () => {
      tab.uidHistory = [{ uid: '100000001', username: 'Player' }];
      refresh(fixture);
      const toggle = el.querySelector('.uid-history-toggle');
      expect(toggle?.getAttribute('aria-label')).toBe('Recent UIDs');
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      tab.toggleUidHistoryDropdown();
      refresh(fixture);
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    });

    it('keeps the Enka status region in the dialog while its text changes', () => {
      tab.showEnkaImportModal = true;
      refresh(fixture);
      const region = el.querySelector('#enka-import-status');
      expect(region?.getAttribute('role')).toBe('status');
      expect(region?.textContent?.trim()).toBe('');
      expect(region?.closest('dialog')?.getAttribute('aria-describedby')).toBe('enka-import-status');

      tab.enkaImportError = 'Something went wrong';
      refresh(fixture);
      expect(el.querySelector('#enka-import-status')).toBe(region);
      expect(region?.textContent?.trim()).toBe('Something went wrong');
    });

    it('marks the agent filter icons as pressed while they filter', () => {
      // The Add Agent dialog is a child component since slice 4.10d
      tab.addAgentDialog().showAddAgentModal = true;
      refresh(fixture);
      const fire = el.querySelector('.icon-filter-btn[title="Fire"]');
      expect(fire?.getAttribute('aria-pressed')).toBe('false');
      tab.addAgentDialog().toggleElementFilter('Fire');
      refresh(fixture);
      expect(fire?.getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('NavigationComponent', () => {
    it('leaves the link icons out of the link names', () => {
      const el = render(TestBed.createComponent(NavigationComponent));
      const icons = Array.from(el.querySelectorAll('img.nav-icon'));
      expect(icons.length).toBe(4);
      expect(icons.map((i) => i.getAttribute('alt'))).toEqual(['', '', '', '']);
    });

    it('reads the What\'s New dot as "(new version)"', () => {
      // no What's New visit stored, so the dot shows
      localStorage.removeItem('last_viewed_version');
      const el = render(TestBed.createComponent(NavigationComponent));
      const badge = el.querySelector('.badge');
      expect(badge?.querySelector('.sr-only')?.textContent?.trim()).toBe('(new version)');
      expect(badge?.closest('a')?.textContent?.replace(/\s+/g, ' ').trim()).toBe("What's New (new version)");
    });
  });

  // Live regions (MOB-18): each region is in the page before its text changes, so the change is announced
  describe('live regions', () => {
    it('announces a toast message from a region that stays in the page', () => {
      const fixture = TestBed.createComponent(NotificationComponent);
      const el = render(fixture);
      const region = el.querySelector('[role="status"]');
      expect(region?.textContent?.trim()).toBe('');

      TestBed.inject(NotificationService).show('Plan saved successfully!', 'success', 0);
      refresh(fixture);
      expect(el.querySelector('[role="status"]')).toBe(region);
      expect(region?.textContent?.trim()).toBe('Plan saved successfully!');
      // the visible copy is hidden from screen readers, and the buttons are outside the region
      expect(el.querySelector('.notification span')?.getAttribute('aria-hidden')).toBe('true');
      expect(region?.querySelector('button')).toBeNull();
    });

    it('announces the update banner from a region that stays in the page', () => {
      const fixture = TestBed.createComponent(UpdateNotificationComponent);
      const el = render(fixture);
      const region = el.querySelector('[role="status"]');
      expect(region?.textContent?.trim()).toBe('');

      fixture.componentInstance.testUpdateNotification();
      refresh(fixture);
      expect(el.querySelector('[role="status"]')).toBe(region);
      expect(Array.from(region?.children ?? []).map((c) => c.textContent?.trim())).toEqual([
        'Update Available',
        'A new version is ready to install',
      ]);
      expect(el.querySelector('.update-text')?.getAttribute('aria-hidden')).toBe('true');
    });
  });

  describe('UpgradePlansComponent', () => {
    it('marks the empty new-plan fields invalid after a failed create, until they change', async () => {
      const fixture = TestBed.createComponent(UpgradePlansComponent);
      const el = render(fixture);
      const name = el.querySelector('input[aria-label="New plan name"]');
      const agent = el.querySelector('select[aria-label="New plan agent"]');
      expect(name?.hasAttribute('aria-invalid')).toBe(false);
      await fixture.componentInstance.createNewPlan();
      fixture.detectChanges();
      expect(name?.getAttribute('aria-invalid')).toBe('true');
      expect(agent?.getAttribute('aria-invalid')).toBe('true');
      name?.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(name?.hasAttribute('aria-invalid')).toBe(false);
    });
  });

  describe('AppComponent skip link', () => {
    /** The protected handler, reached through a cast. */
    type Skip = { skipToMain(event: Event, main: HTMLElement): void };
    let main: HTMLElement;
    let app: Skip;

    beforeEach(() => {
      // jsdom has no matchMedia; the loading overlay reads the reduced-motion setting when the app is created
      vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
      app = TestBed.createComponent(AppComponent).componentInstance as unknown as Skip;
      main = document.createElement('main');
      document.body.append(main);
    });

    afterEach(() => main?.remove());

    it('focuses main without loading the link and drops the tabindex on the first pointer press', () => {
      const click = new Event('click', { cancelable: true });
      app.skipToMain(click, main);
      expect(click.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(main);
      expect(main.getAttribute('tabindex')).toBe('-1');
      main.dispatchEvent(new Event('pointerdown'));
      expect(main.hasAttribute('tabindex')).toBe(false);
    });

    it('drops the tabindex when focus leaves main, and leaves no listener behind', () => {
      app.skipToMain(new Event('click', { cancelable: true }), main);
      main.blur();
      expect(main.hasAttribute('tabindex')).toBe(false);
      main.setAttribute('tabindex', '0');
      main.dispatchEvent(new Event('pointerdown'));
      expect(main.getAttribute('tabindex')).toBe('0');
    });
  });
});
