import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ChangeDetectorRef } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';

import { OWNING_UID_STORAGE_KEY } from '../constants/storage-keys';
import type { UpgradePlan } from '../models/upgrade-plan.model';
import type { WEngine } from '../models/wengine.model';
import { type AgentBuild, BuildService } from '../services/build.service';
import type { EnkaImportResult } from '../services/enka-api.service';
import type { ImportComparison } from '../services/enka-import.service';
import { NotificationService } from '../services/notification.service';
import { CharacterTabComponent } from './character-tab/character-tab.component';
import { CreditsComponent } from './credits/credits.component';
import { NotificationComponent } from './notification/notification.component';
import { PrivacyPolicyComponent } from './privacy-policy/privacy-policy.component';
import { UpdateNotificationComponent } from './update-notification/update-notification.component';
import { UpgradePlansComponent } from './upgrade-plans/upgrade-plans.component';

/**
 * Icons and button styles from the UI cleanup (trunk 7.1.18-7.1.22).
 *
 * Text glyphs (×, →, ←, ✓, ✗, ⚠) were swapped for Phosphor icons. These specs check the
 * icon actually renders as an SVG, the old glyph is gone, and icon-only
 * buttons still have an accessible name now that their text is an image.
 */
describe('UI icons and button styles', () => {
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
    localStorage.removeItem(OWNING_UID_STORAGE_KEY);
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

  /** The button renders an SVG icon and no leftover text glyph. */
  function expectIconOnly(button: Element | null, glyph: string): void {
    expect(button, 'button exists').not.toBeNull();
    expect(button?.querySelector('svg'), 'renders an SVG').not.toBeNull();
    expect(button?.textContent ?? '').not.toContain(glyph);
  }

  describe('NotificationComponent', () => {
    it('closes with an icon button that has an accessible name', () => {
      const fixture = TestBed.createComponent(NotificationComponent);
      fixture.detectChanges();
      TestBed.inject(NotificationService).show('Saved', 'success', 0);
      const el = render(fixture);

      const close = el.querySelector('.notification-close');
      expectIconOnly(close, '×');
      expect(close?.getAttribute('aria-label')).toBe('Dismiss notification');
    });
  });

  describe('PrivacyPolicyComponent', () => {
    it('shows an arrow icon on the back link instead of a text arrow', () => {
      const el = render(TestBed.createComponent(PrivacyPolicyComponent));

      const back = el.querySelector('.back-button');
      expectIconOnly(back, '←');
      expect(back?.textContent?.trim()).toBe('Back to Characters');
    });
  });

  describe('CreditsComponent', () => {
    it('has no text arrows on its links', () => {
      const el = render(TestBed.createComponent(CreditsComponent));

      const links = Array.from(el.querySelectorAll('.credit-link'));
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        expect(link.textContent).not.toContain('→');
      }
    });
  });

  describe('UpdateNotificationComponent', () => {
    it('renders the refresh icon as an SVG', () => {
      const fixture = TestBed.createComponent(UpdateNotificationComponent);
      // ngOnInit sets updateAvailable from the service, so show the popup
      // afterwards the same way the dev "Test Update" button does.
      fixture.detectChanges();
      fixture.componentInstance.testUpdateNotification();
      const el = render(fixture);

      expect(el.querySelector('.update-icon svg')).not.toBeNull();
    });
  });

  describe('CharacterTabComponent warning icons', () => {
    it('shows the Enka cache note with an icon instead of an emoji', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      fixture.componentInstance.showEnkaImportModal = true;
      refresh(fixture);

      const icon: HTMLElement | null = fixture.nativeElement.querySelector('.alert-warning .alert-icon');
      expect(icon, 'cache note shown').not.toBeNull();
      expect(icon?.querySelector('ng-icon svg'), 'renders an SVG').not.toBeNull();
      expect(icon?.textContent).not.toContain('⚠');
    });
  });

  describe('CharacterTabComponent disc set picker', () => {
    it('closes with an icon button', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      const tab = fixture.componentInstance;
      // The disc picker is in the disc dialogs child component since slice 4.10d
      tab.discDialogs().selectedDiscSlot = 'Drive1';
      tab.discDialogs().showDiscPicker = true;
      refresh(fixture);

      const close = fixture.nativeElement.querySelector('dialog[aria-labelledby="disc-picker-title"] .close-btn');
      expectIconOnly(close, '×');
      expect(close?.getAttribute('aria-label')).toBe('Close');
    });
  });

  /** A build with one disc in Drive1, enough for the build panel to render. */
  function testBuild(): AgentBuild {
    // Only the fields the build panel reads
    return {
      id: 'build-1',
      agentId: '1601',
      name: 'Test',
      element: 'Fire',
      specialty: 'Attack',
      level: 60,
      mindscapeLevel: 0,
      wEngineRefinement: 1,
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

  describe('CharacterTabComponent disc unequip button', () => {
    it('sits in the disc header and unequips without opening the disc editor', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      const tab = fixture.componentInstance;
      tab.selectedBuild = testBuild();
      const unequipped = vi.spyOn(TestBed.inject(BuildService), 'unequipDisc').mockResolvedValue(undefined);
      const edit = vi.spyOn(tab.discDialogs(), 'openDiscEdit');
      refresh(fixture);

      const button: HTMLButtonElement | null = fixture.nativeElement.querySelector('.disc-card .unequip-btn');
      expect(button, 'button rendered').not.toBeNull();
      expect(button?.closest('.disc-header-right'), 'inside the header row').not.toBeNull();
      expect(button?.getAttribute('aria-label')).toBe('Unequip disc');
      expectIconOnly(button, '×');

      button?.click();
      expect(unequipped).toHaveBeenCalledWith('build-1', 'Drive1');
      expect(edit).not.toHaveBeenCalled();
    });
  });

  describe('CharacterTabComponent W-Engine picker', () => {
    it('lists W-Engines alphabetically with no Sort By menu', () => {
      const fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
      const tab = fixture.componentInstance;
      // Only the fields the picker reads
      tab.referenceWEngines = ['Steel Cushion', 'Crimson Thirst', 'Deep Sea Visitor'].map(
        (name, i) => ({ id: `w${i}`, name, rarity: 'S', specialty: 'Attack', baseAtk: 700 - i }) as unknown as WEngine,
      );
      tab.selectedBuild = testBuild();

      expect(tab['filteredWEngines']().map((w) => w.name)).toEqual([
        'Crimson Thirst',
        'Deep Sea Visitor',
        'Steel Cushion',
      ]);

      tab.showWEnginePicker = true;
      refresh(fixture);
      const labels = Array.from(fixture.nativeElement.querySelectorAll('.wengine-picker-controls label')).map((l) =>
        (l as HTMLElement).textContent?.trim(),
      );
      expect(labels, 'picker rendered').toContain('Rank');
      expect(labels).not.toContain('Sort By');
    });
  });

  describe('UpgradePlansComponent main stat toggles', () => {
    it('marks OK and Bad main stats with icons instead of text glyphs', () => {
      const fixture = TestBed.createComponent(UpgradePlansComponent);
      render(fixture);
      const component = fixture.componentInstance;
      const [badStat] = component.getMainStatsForSlot('Drive4');
      const plan: UpgradePlan = {
        id: 'test-plan',
        name: 'Test Plan',
        agentId: 'test-agent',
        setPreferences: { type: '4pc+2pc', preferredSets: [] },
        mainStatPreferences: { Drive4: { [badStat]: 'Not Acceptable' }, Drive5: {}, Drive6: {} },
        substatPriorities: {},
        customBreakpoints: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      component.selectedPlan = plan;
      refresh(fixture);

      const statuses = Array.from(
        fixture.nativeElement.querySelectorAll('.main-stat-item .stat-status'),
      ) as HTMLElement[];
      const labels = statuses.map((s) => s.textContent?.trim());
      expect(labels).toContain('OK');
      expect(labels).toContain('Bad');
      for (const s of statuses) {
        expect(s.querySelector('ng-icon svg'), 'renders an SVG').not.toBeNull();
        expect(s.textContent).not.toMatch(/[✓✗]/);
      }
    });
  });

  describe('CharacterTabComponent confirm dialog', () => {
    function confirmButton(fixture: ComponentFixture<CharacterTabComponent>): HTMLElement {
      refresh(fixture);
      return fixture.nativeElement.querySelector(
        'dialog[aria-labelledby="confirm-dialog-title"] .modal-actions button:last-child',
      );
    }

    let fixture: ComponentFixture<CharacterTabComponent>;

    beforeEach(() => {
      fixture = TestBed.createComponent(CharacterTabComponent);
      render(fixture);
    });

    it('uses the red danger button by default', () => {
      fixture.componentInstance.showConfirmation('Delete Build', 'Sure?', () => {}, 'Delete');
      const button = confirmButton(fixture);

      expect(button.classList).toContain('btn-danger');
      expect(button.classList).not.toContain('btn-primary');
    });

    it('uses the normal primary button for routine confirmations', () => {
      fixture.componentInstance.showConfirmation('Import from UID', 'Import?', () => {}, 'Import', 'Cancel', false);
      const button = confirmButton(fixture);

      expect(button.classList).toContain('btn-primary');
      expect(button.classList).not.toContain('btn-danger');
    });

    it('goes back to danger for the next dialog after a routine one', () => {
      const tab = fixture.componentInstance;
      tab.showConfirmation('Import from UID', 'Import?', () => {}, 'Import', 'Cancel', false);
      tab.closeConfirmDialog();
      tab.showConfirmation('Delete Build', 'Sure?', () => {}, 'Delete');

      expect(confirmButton(fixture).classList).toContain('btn-danger');
    });

    // Only the fields buildImportConfirmation reads
    const player = { playerName: 'Player' } as unknown as EnkaImportResult;
    const updating = { newBuilds: [], updatedBuilds: [{}] } as unknown as ImportComparison;

    it('asks for an import from your own UID with the normal button', () => {
      localStorage.setItem(OWNING_UID_STORAGE_KEY, '100000001');
      const confirm = fixture.componentInstance['buildImportConfirmation']('100000001', player, 'summary', updating);

      expect(confirm.confirmText).toBe('Import');
      expect(confirm.danger).toBe(false);
    });

    it('keeps the red button for an import that overwrites builds from another UID', () => {
      localStorage.setItem(OWNING_UID_STORAGE_KEY, '100000001');
      const confirm = fixture.componentInstance['buildImportConfirmation']('100000002', player, 'summary', updating);

      expect(confirm.confirmText).toBe('Overwrite my builds');
      expect(confirm.danger).toBe(true);
    });
  });
});
