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

/** Private state read by the tests, reached through a cast. */
type Internals = {
  isShareOptionUpdating: boolean;
  isColorUpdating: boolean;
  saveCustomizations: () => void;
  loadEnkaServices(): Promise<{ api: EnkaApiService; importer: EnkaImportService }>;
};

// NG-18 (slice 4.7b): character-tab's timeouts run through deferDom(), so they keep their delays and are cancelled
// when the component is destroyed.
describe('CharacterTabComponent deferred timeouts', () => {
  let fixture: ComponentFixture<CharacterTabComponent>;
  let component: CharacterTabComponent;
  let internals: Internals;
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
    // The renderer and the storage write are not under test
    generate = vi.spyOn(component, 'generateShareImage').mockResolvedValue(undefined);
    vi.spyOn(internals, 'saveCustomizations').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    localStorage.removeItem(UID_HISTORY_STORAGE_KEY);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('regenerates the share image after 50 ms and releases the option guard 100 ms later', () => {
    component.onShareOptionChange();
    expect(internals.isShareOptionUpdating).toBe(true);
    vi.advanceTimersByTime(49);
    expect(generate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(generate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(99);
    expect(internals.isShareOptionUpdating).toBe(true);
    vi.advanceTimersByTime(1);
    expect(internals.isShareOptionUpdating).toBe(false);
  });

  it('releases the accent color guard after 100 ms', () => {
    component.selectAccentColor('#FF0000');
    expect(internals.isColorUpdating).toBe(true);
    vi.advanceTimersByTime(99);
    expect(internals.isColorUpdating).toBe(true);
    vi.advanceTimersByTime(1);
    expect(internals.isColorUpdating).toBe(false);
  });

  it('runs none of them after the component is destroyed', () => {
    component.selectAccentColor('#00FF00');
    fixture.destroy();
    vi.advanceTimersByTime(10_000);
    expect(generate).not.toHaveBeenCalled();
    expect(internals.isColorUpdating).toBe(true);
    expect(internals.isShareOptionUpdating).toBe(true);
  });

  // Found in the slice 4.8b review: Reset All set '#F4B942', so the Gold swatch and Reset All read it as a custom color.
  it('resets the accent color to the Gold preset as the swatches compare it', async () => {
    vi.spyOn(component, 'selectedBuild', 'get').mockReturnValue({ agentId: '1011' } as AgentBuild); // only agentId is read
    vi.spyOn(TestBed.inject(DbService), 'deleteShareCustomization').mockResolvedValue(undefined);
    component.accentColor = '#ff0000';
    component.hexInputValue = '#ff0000';
    await component.resetAllCustomizations();
    expect(component.accentColor).toBe('#f4b942');
    expect(component.hexInputValue).toBe('#f4b942');
    expect(component.isCustomColor()).toBe(false);
    expect(component.hasAnyCustomizations()).toBe(false);
  });

  // A typed hex is stored in upper case ("Convert to uppercase for consistency"), so colors compare without regard to case.
  it('reads a preset typed in upper case as that preset, not as a custom color', () => {
    component.accentColor = '#F4B942';
    expect(component.isCustomColor()).toBe(false);
    expect(component.hasAnyCustomizations()).toBe(false);
    component.accentColor = '#FF4444';
    expect(component.isCustomColor()).toBe(false);
    expect(component.hasAnyCustomizations()).toBe(true);
    component.accentColor = '#123456';
    expect(component.isCustomColor()).toBe(true);
  });

  it('resets the hex field together with the color when an incomplete hex loses focus', () => {
    component.onHexInputChange('#f4');
    expect(component.accentColor).toBe('#F4');
    component.validateHexInput();
    expect(component.accentColor).toBe('#f4b942');
    expect(component.hexInputValue).toBe('#f4b942');
  });

  it('clears the loadout name error when its form is cancelled, so a reopened form starts clean', () => {
    component.errorFields.add('newLoadoutName');
    component.cancelSaveCurrentLoadout();
    expect(component.errorFields.has('newLoadoutName')).toBe(false);
    component.errorFields.add('newLoadoutName');
    component.cancelCreateEmptyLoadout();
    expect(component.errorFields.has('newLoadoutName')).toBe(false);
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
