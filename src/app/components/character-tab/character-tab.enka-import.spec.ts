import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY, of } from 'rxjs';
import { OWNING_UID_STORAGE_KEY, UID_HISTORY_STORAGE_KEY } from '../../constants/storage-keys';
import { Agent } from '../../models/agent.model';
import { AgentService } from '../../services/agent.service';
import { DbService } from '../../services/db.service';
import type { EnkaApiService, EnkaImportResult } from '../../services/enka-api.service';
import type { EnkaImportService, ImportComparison } from '../../services/enka-import.service';
import { UID_IMPORT_MESSAGES } from '../../utils/uid-import-errors';
import { CharacterTabComponent } from './character-tab.component';

type Confirmation = { title: string; message: string; confirmText: string };
/** The private helpers under test or stubbed, reached through a cast. */
type Internals = {
  buildImportConfirmation(uid: string, r: EnkaImportResult, summary: string, c: ImportComparison): Confirmation;
  buildNoChangesMessage(r: EnkaImportResult): string;
  loadEnkaServices(): Promise<{ api: EnkaApiService; importer: EnkaImportService }>;
  buildImportSummaryMessage(...args: unknown[]): string;
};

// The different-UID warning is folded into the import confirmation (user, 2026-11-12): it appears
// only when a previous import came from another UID and an existing build would be overwritten.
describe('CharacterTabComponent Enka import messages', () => {
  let component: CharacterTabComponent;
  let internals: Internals;
  let http: HttpTestingController;

  const result = (builds: Array<{ agentId: string }> = [], extra: Partial<EnkaImportResult> = {}): EnkaImportResult =>
    ({
      uid: '200',
      playerName: 'Friend',
      builds,
      unknownAgentIds: [],
      showcaseCount: builds.length,
      ...extra,
    }) as unknown as EnkaImportResult; // only these fields are read

  const comparison = (updated: number, added: number): ImportComparison =>
    ({
      newBuilds: Array.from({ length: added }, () => ({})),
      updatedBuilds: Array.from({ length: updated }, () => ({ old: {}, new: {} })),
      unchangedBuilds: [],
      newDiscs: [],
    }) as unknown as ImportComparison; // only the array lengths are read

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    localStorage.removeItem(OWNING_UID_STORAGE_KEY);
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
    component = TestBed.createComponent(CharacterTabComponent).componentInstance;
    component.ngOnInit();
    internals = component as unknown as Internals;
  });

  afterEach(async () => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    // Let the failed loads log while console is still muted
    await new Promise((resolve) => setTimeout(resolve));
    localStorage.removeItem(OWNING_UID_STORAGE_KEY);
    localStorage.removeItem(UID_HISTORY_STORAGE_KEY);
    vi.restoreAllMocks();
  });

  it('asks plainly when no import has completed on this device yet', () => {
    const c = internals.buildImportConfirmation('200', result(), 'Summary', comparison(2, 0));
    expect(c.title).toBe('Import from UID');
    expect(c.confirmText).toBe('Import');
  });

  it('asks plainly when re-importing the same UID', () => {
    localStorage.setItem(OWNING_UID_STORAGE_KEY, '200');
    const c = internals.buildImportConfirmation('200', result(), 'Summary', comparison(2, 0));
    expect(c.title).toBe('Import from UID');
  });

  it('warns when another UID would overwrite existing builds', () => {
    localStorage.setItem(OWNING_UID_STORAGE_KEY, '100');
    const c = internals.buildImportConfirmation('200', result(), 'Summary', comparison(1, 3));
    expect(c.title).toBe('Import from a different UID?');
    expect(c.confirmText).toBe('Overwrite my builds');
    expect(c.message).toContain('Your saved builds came from UID 100, but you are importing UID 200 (Friend).');
    expect(c.message).toContain('Summary');
    expect(c.message.endsWith('Continue?')).toBe(true);
  });

  it('does not warn when another UID only adds new builds', () => {
    localStorage.setItem(OWNING_UID_STORAGE_KEY, '100');
    const c = internals.buildImportConfirmation('200', result(), 'Summary', comparison(0, 3));
    expect(c.title).toBe('Import from UID');
  });

  it('names the showcased agents, sorted, when nothing changed', async () => {
    vi.spyOn(TestBed.inject(DbService), 'getAllAgents').mockResolvedValue([
      { id: '1631', name: 'Severian' } as Agent,
      { id: '1011', name: 'Anby' } as Agent, // only id and name are read
    ]);
    await TestBed.inject(AgentService).loadAgents();
    const message = internals.buildNoChangesMessage(result([{ agentId: '1631' }, { agentId: '1011' }]));
    expect(message).toBe(
      'Your showcased agents (Anby, Severian) are already up to date. Only agents in your in-game ' +
        "Character Showcase can be imported; other agents weren't changed.",
    );
  });

  // Slice 4.8b step 1: reopening the modal used to clear the message it was reopened to show.
  it('shows the save error in the reopened modal when saving the import fails', async () => {
    const importer = {
      compareBuilds: vi.fn().mockResolvedValue(comparison(0, 1)),
      importBuilds: vi.fn().mockRejectedValue(new Error('write failed')),
    };
    const api = { fetchPlayerData: () => of(result([{ agentId: '1011' }])) };
    vi.spyOn(internals, 'loadEnkaServices').mockResolvedValue({
      api: api as unknown as EnkaApiService, // only fetchPlayerData is called
      importer: importer as unknown as EnkaImportService, // only compareBuilds and importBuilds are called
    });
    vi.spyOn(internals, 'buildImportSummaryMessage').mockReturnValue('Summary');

    component.openEnkaImportModal();
    component.enkaUid = '200';
    await component.importFromEnka();
    expect(component.showEnkaImportModal).toBe(false);
    expect(component.showConfirmDialog).toBe(true);

    component.confirmAction();
    await vi.waitFor(() => expect(component.showEnkaImportModal).toBe(true));
    expect(importer.importBuilds).toHaveBeenCalledTimes(1);
    expect(component.enkaImportError).toBe(UID_IMPORT_MESSAGES.saveFailed);
  });
});
