import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY, of } from 'rxjs';
import { UID_HISTORY_STORAGE_KEY } from '../../constants/storage-keys';
import type { AgentBuild } from '../../services/build.service';
import { DbService } from '../../services/db.service';
import type { EnkaApiService, EnkaImportResult } from '../../services/enka-api.service';
import type { EnkaImportService } from '../../services/enka-import.service';
import { CharacterTabComponent } from './character-tab.component';
import { DiscDialogsComponent } from './disc-dialogs.component';
import { ShareDialogComponent } from './share-dialog.component';

/** Private state read by the tests, reached through a cast. */
type Internals = {
  loadEnkaServices(): Promise<{ api: EnkaApiService; importer: EnkaImportService }>;
};
/** The share dialog's private state (a child component since slice 4.10d), reached through a cast. */
type ShareInternals = {
  isShareOptionUpdating: boolean;
  isColorUpdating: boolean;
  saveCustomizations: () => void;
};

// NG-18 (slice 4.7b): character-tab's timeouts run through deferDom(), so they keep their delays and are cancelled
// when the component is destroyed.
describe('CharacterTabComponent deferred timeouts', () => {
  let fixture: ComponentFixture<CharacterTabComponent>;
  let component: CharacterTabComponent;
  let internals: Internals;
  let shareFixture: ComponentFixture<ShareDialogComponent>;
  let share: ShareDialogComponent;
  let shareInternals: ShareInternals;
  let http: HttpTestingController;
  let generate: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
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
    fixture = TestBed.createComponent(CharacterTabComponent);
    component = fixture.componentInstance;
    internals = component as unknown as Internals;
    // The share dialog, created on its own with neutral inputs (none of these tests reads them before setting its own)
    shareFixture = TestBed.createComponent(ShareDialogComponent);
    share = shareFixture.componentInstance;
    shareInternals = share as unknown as ShareInternals;
    const shareInputs: Record<string, unknown> = {
      selectedBuild: null,
      referenceAgents: [],
      referenceDiscSets: [],
      inGameStatsMode: false,
      buildScore: () => null,
      substatBreakdown: () => ({ breakdown: [], totalEffectiveSubstats: 0 }),
      isArmorerAgent: () => false,
      isRuptureAgent: () => false,
      getDiscScore: () => null,
    };
    for (const [name, value] of Object.entries(shareInputs)) shareFixture.componentRef.setInput(name, value);
    // The renderer and the storage write are not under test
    generate = vi.spyOn(share, 'generateShareImage').mockResolvedValue(undefined);
    vi.spyOn(shareInternals, 'saveCustomizations').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    localStorage.removeItem(UID_HISTORY_STORAGE_KEY);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('regenerates the share image after 50 ms and releases the option guard 100 ms later', () => {
    share.onShareOptionChange();
    expect(shareInternals.isShareOptionUpdating).toBe(true);
    vi.advanceTimersByTime(49);
    expect(generate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(generate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(99);
    expect(shareInternals.isShareOptionUpdating).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shareInternals.isShareOptionUpdating).toBe(false);
  });

  it('releases the accent color guard after 100 ms', () => {
    share.selectAccentColor('#FF0000');
    expect(shareInternals.isColorUpdating).toBe(true);
    vi.advanceTimersByTime(99);
    expect(shareInternals.isColorUpdating).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shareInternals.isColorUpdating).toBe(false);
  });

  it('runs none of them after the component is destroyed', () => {
    share.selectAccentColor('#00FF00');
    shareFixture.destroy();
    vi.advanceTimersByTime(10_000);
    expect(generate).not.toHaveBeenCalled();
    expect(shareInternals.isColorUpdating).toBe(true);
    expect(shareInternals.isShareOptionUpdating).toBe(true);
  });

  // Found in the slice 4.8b review: Reset All set '#F4B942', so the Gold swatch and Reset All read it as a custom color.
  it('resets the accent color to the Gold preset as the swatches compare it', async () => {
    vi.spyOn(share, 'selectedBuild', 'get').mockReturnValue({ agentId: '1011' } as AgentBuild); // only agentId is read
    vi.spyOn(TestBed.inject(DbService), 'deleteShareCustomization').mockResolvedValue(undefined);
    share.accentColor = '#ff0000';
    share.hexInputValue = '#ff0000';
    await share.resetAllCustomizations();
    expect(share.accentColor).toBe('#f4b942');
    expect(share.hexInputValue).toBe('#f4b942');
    expect(share.isCustomColor()).toBe(false);
    expect(share.hasAnyCustomizations()).toBe(false);
  });

  // A typed hex is stored in upper case ("Convert to uppercase for consistency"), so colors compare without regard to case.
  it('reads a preset typed in upper case as that preset, not as a custom color', () => {
    share.accentColor = '#F4B942';
    expect(share.isCustomColor()).toBe(false);
    expect(share.hasAnyCustomizations()).toBe(false);
    share.accentColor = '#FF4444';
    expect(share.isCustomColor()).toBe(false);
    expect(share.hasAnyCustomizations()).toBe(true);
    share.accentColor = '#123456';
    expect(share.isCustomColor()).toBe(true);
  });

  it('resets the hex field together with the color when an incomplete hex loses focus', () => {
    share.onHexInputChange('#f4');
    expect(share.accentColor).toBe('#F4');
    share.validateHexInput();
    expect(share.accentColor).toBe('#f4b942');
    expect(share.hexInputValue).toBe('#f4b942');
  });

  it('clears the loadout name error when its form is cancelled, so a reopened form starts clean', () => {
    // Loadouts is in the disc dialogs child component since slice 4.10d, created here on its own
    const discsFixture = TestBed.createComponent(DiscDialogsComponent);
    const discsInputs: Record<string, unknown> = {
      selectedBuild: null,
      referenceDiscSets: [],
      referenceAgents: [],
      allDiscs: [],
      equippedDiscScores: () => ({}),
      getDiscScore: () => null,
      isPrioritySubstat: () => false,
      isArmorerAgent: () => false,
      isRuptureAgent: () => false,
    };
    for (const [name, value] of Object.entries(discsInputs)) discsFixture.componentRef.setInput(name, value);
    const discs = discsFixture.componentInstance;
    discs.errorFields.add('newLoadoutName');
    discs.cancelSaveCurrentLoadout();
    expect(discs.errorFields.has('newLoadoutName')).toBe(false);
    discs.errorFields.add('newLoadoutName');
    discs.cancelCreateEmptyLoadout();
    expect(discs.errorFields.has('newLoadoutName')).toBe(false);
  });

  describe('UID import "nothing changed" auto-close', () => {
    beforeEach(() => {
      const result = {
        uid: '200',
        playerName: 'Friend',
        builds: [{ agentId: '1011' }],
        unknownAgentIds: [],
        showcaseCount: 1,
      };
      const comparison = { newBuilds: [], updatedBuilds: [], unchangedBuilds: [{}], newDiscs: [] };
      vi.spyOn(internals, 'loadEnkaServices').mockResolvedValue({
        api: { fetchPlayerData: () => of(result as unknown as EnkaImportResult) } as unknown as EnkaApiService, // only fetchPlayerData is called
        importer: { compareBuilds: vi.fn().mockResolvedValue(comparison) } as unknown as EnkaImportService, // only compareBuilds is called
      });
    });

    // 22 words: 1,000 ms + 22 x 400 ms (readingTimeMs); it closed after 2 s before, cutting screen readers short.
    it('keeps the message up long enough to be read aloud, then closes', async () => {
      component.openEnkaImportModal();
      component.enkaUid = '200';
      await component.importFromEnka();
      expect(component.enkaImportSuccess).toBe(
        "Your showcased agents are already up to date. Only agents in your in-game Character Showcase can be imported; other agents weren't changed.",
      );
      vi.advanceTimersByTime(9_799);
      expect(component.showEnkaImportModal).toBe(true);
      vi.advanceTimersByTime(1);
      expect(component.showEnkaImportModal).toBe(false);
    });

    // The tab cancels its own deferred timers when it is destroyed (the share dialog's are tested above)
    it('does not close the modal after the tab is destroyed', async () => {
      component.openEnkaImportModal();
      component.enkaUid = '200';
      await component.importFromEnka();
      const close = vi.spyOn(component, 'closeEnkaImportModal');
      fixture.destroy();
      vi.advanceTimersByTime(60_000);
      expect(close).not.toHaveBeenCalled();
    });

    it('does not close the modal when it was closed and opened again before the delay ran out', async () => {
      component.openEnkaImportModal();
      component.enkaUid = '200';
      await component.importFromEnka();
      component.closeEnkaImportModal();
      component.openEnkaImportModal();
      vi.advanceTimersByTime(60_000);
      expect(component.showEnkaImportModal).toBe(true);
    });

    it('does not close the modal over a second import started while the message is up', async () => {
      component.openEnkaImportModal();
      component.enkaUid = '200';
      await component.importFromEnka();
      vi.advanceTimersByTime(5_000);
      component.enkaUid = '200';
      await component.importFromEnka();
      vi.advanceTimersByTime(9_799); // the first timer would have fired 4,800 ms in
      expect(component.showEnkaImportModal).toBe(true);
      vi.advanceTimersByTime(1);
      expect(component.showEnkaImportModal).toBe(false);
    });
  });
});
