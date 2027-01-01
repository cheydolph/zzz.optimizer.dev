import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SwUpdate } from '@angular/service-worker';
import { EMPTY } from 'rxjs';
import { DISC_MAIN_STAT_MAX } from '../../constants/main-stat-possibilities';
import type { DiscSlot } from '../../models/agent.model';
import type { Disc } from '../../models/disc.model';
import { type AgentBuild, BuildService } from '../../services/build.service';
import { DiscService } from '../../services/disc.service';
import type { DiscSet } from '../../services/disc-set.service';
import { CharacterTabComponent } from './character-tab.component';
import { DiscDialogsComponent } from './disc-dialogs.component';

// BUG-17 (slice 4.6b): the build view's write paths hand the service new objects and never write into the
// builds the service emitted (deep-frozen here, so an in-place write throws).
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('CharacterTabComponent build writes (BUG-17)', () => {
  let component: CharacterTabComponent;
  let buildService: BuildService;
  let http: HttpTestingController;
  const build = (id: string, extra: Partial<AgentBuild> = {}) =>
    ({ id, agentId: '1011', name: id, equippedDiscs: {}, ...extra }) as unknown as AgentBuild; // only these fields are read

  beforeEach(() => {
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
    buildService = TestBed.inject(BuildService);
    component = TestBed.createComponent(CharacterTabComponent).componentInstance;
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    vi.restoreAllMocks();
  });

  it('toggles a disc of a build without enabledDiscs by passing a new object', async () => {
    const update = vi.spyOn(buildService, 'updateBuild').mockResolvedValue();
    component.selectedBuild = deepFreeze(build('b1'));

    await component.onDiscToggle('Drive1');

    expect(update).toHaveBeenCalledExactlyOnceWith('b1', { enabledDiscs: { Drive1: false } });
    expect(component.selectedBuild.enabledDiscs).toBeUndefined();
  });

  it('passes the chosen plan to the service instead of writing it into the build', async () => {
    const update = vi.spyOn(buildService, 'updateBuild').mockResolvedValue();
    component.selectedBuild = deepFreeze(build('b1', { activeUpgradePlanId: 'old' }));

    await component.onUpgradePlanChange('new');
    await component.onUpgradePlanChange(undefined);

    expect(update.mock.calls).toEqual([
      ['b1', { activeUpgradePlanId: 'new' }],
      ['b1', { activeUpgradePlanId: undefined }],
    ]);
    expect(component.selectedBuild.activeUpgradePlanId).toBe('old');
  });

  it('reorders a copy of the emitted builds on drop', async () => {
    const reorder = vi.spyOn(buildService, 'reorderBuilds').mockResolvedValue();
    const [a, b, c] = [build('a'), build('b'), build('c')];
    component.builds = deepFreeze([a, b, c]);

    await component.onBuildDrop({ previousIndex: 0, currentIndex: 2 } as CdkDragDrop<AgentBuild[]>);

    expect(reorder).toHaveBeenCalledExactlyOnceWith([b, c, a]);
    expect(component.builds).toEqual([a, b, c]);
  });
});

// NG-07b (slice 4.6b): the disc form, the compare form, and the new loadout's discs are signals whose computed()
// option lists and scores follow them only if every change replaces the state. Each state is deep-frozen before
// the next handler runs, so an in-place write throws.
type OptionRows = () => Array<Array<{ value: string }>>;
// The computed() option lists are protected (template-only); read them as the display checks read theirs
const optionRows = (c: DiscDialogsComponent) =>
  c as unknown as { discFormSubstatOptions: OptionRows; compareSubstatOptions: OptionRows };
const drive4Max = new Map(Object.entries(DISC_MAIN_STAT_MAX.Drive4));

describe('CharacterTabComponent form state (NG-07b)', () => {
  // The disc form, Compare and Loadouts are in the disc dialogs child component since slice 4.10d, created alone
  let fixture: ComponentFixture<DiscDialogsComponent>;
  let component: DiscDialogsComponent;
  let http: HttpTestingController;
  const emptyRows = () => [0, 1, 2, 3].map(() => ({ type: '' as const, value: '' as string | number }));
  const disc = (uid: string, slot: DiscSlot) =>
    ({
      uid,
      slot,
      set: 'Woodpecker Electro',
      rarity: 'S',
      level: 15,
      mainStat: { type: 'HP', value: 2200 },
      subStats: [],
      lock: false,
    }) as Disc;

  beforeEach(() => {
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
    fixture = TestBed.createComponent(DiscDialogsComponent);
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
    for (const [name, value] of Object.entries(discsInputs)) fixture.componentRef.setInput(name, value);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    for (const req of http.match(() => true)) req.flush({}, { status: 404, statusText: 'Not Found' });
    vi.restoreAllMocks();
  });

  it('replaces the disc form on every change, and its substat options follow', () => {
    component.selectedDiscSlot = 'Drive4';
    component.discFormData = deepFreeze({ mainStatType: '', mainStatValue: '', subStats: emptyRows() });

    component.onMainStatTypeChange('CRIT_Rate');
    expect(component.discFormData.mainStatType).toBe('CRIT_Rate');
    expect(component.discFormData.mainStatValue).toBe(drive4Max.get('CRIT_Rate'));
    expect(
      optionRows(component)
        .discFormSubstatOptions()[0]
        .map((o) => o.value),
    ).not.toContain('CRIT_Rate');

    deepFreeze(component.discFormData);
    component.setDiscFormSubStat(0, { type: 'ATK' });
    deepFreeze(component.discFormData);
    component.setDiscFormSubStat(0, { value: '4.83' });
    deepFreeze(component.discFormData);
    component.validateAndFormatSubStat(0);

    expect(component.discFormData.subStats[0]).toEqual({ type: 'ATK', value: 4.8 });
    const options = optionRows(component).discFormSubstatOptions();
    expect(options[0].map((o) => o.value)).toContain('ATK');
    expect(options[1].map((o) => o.value)).not.toContain('ATK');

    deepFreeze(component.discFormData);
    component.onMainStatTypeChange('');
    expect(component.discFormData.mainStatValue).toBe(0);
  });

  it('replaces the compare disc on every change, and its substat options follow', () => {
    component.compareDiscSlot = 'Drive4';
    component.compareCustomDisc = deepFreeze({
      slot: 'Drive4',
      set: 'Woodpecker Electro',
      rarity: 'S',
      level: 15,
      mainStat: { type: 'ATK%', value: 0 },
      subStats: [],
      lock: false,
    });

    component.onCompareMainStatTypeChange('CRIT_DMG');
    expect(component.compareCustomDisc?.mainStat).toEqual({ type: 'CRIT_DMG', value: drive4Max.get('CRIT_DMG') });

    deepFreeze(component.compareCustomDisc);
    component.updateCompareCustomDisc('subStat-2-type', 'PEN');
    deepFreeze(component.compareCustomDisc);
    component.updateCompareCustomDisc('subStat-2-value', '18');
    deepFreeze(component.compareCustomDisc);
    component.updateCompareCustomDisc('mainStatValue', '40');

    expect(component.compareCustomDisc?.subStats).toEqual([
      { type: '', value: 0 },
      { type: '', value: 0 },
      { type: 'PEN', value: 18 },
    ]);
    expect(component.compareCustomDisc?.mainStat).toEqual({ type: 'CRIT_DMG', value: 40 });
    expect(
      optionRows(component)
        .compareSubstatOptions()[0]
        .map((o) => o.value),
    ).not.toContain('PEN');

    deepFreeze(component.compareCustomDisc);
    component.selectDiscSet({ name: 'Swing Jazz' } as DiscSet);
    expect(component.compareCustomDisc?.set).toBe('Swing Jazz');
  });

  it('blocks saving a Drive 4 to 6 disc with no main stat (TS-08 A2)', () => {
    const rows = [
      { type: 'CRIT_Rate' as const, value: 9.6 },
      { type: 'CRIT_DMG' as const, value: 19.2 },
      { type: 'ATK%' as const, value: 3 },
      { type: 'PEN' as const, value: 9 },
    ];
    component.selectedDiscSlot = 'Drive4';
    component.discFormData = { mainStatType: '', mainStatValue: '', subStats: rows };
    expect(component.getDiscFormError()).toBe('Choose a main stat.');
    component.onMainStatTypeChange('CRIT_DMG');
    expect(component.getDiscFormError()).not.toBe('Choose a main stat.');

    // Drive 1 to 3 have a fixed main stat: the form never asks for one
    component.selectedDiscSlot = 'Drive1';
    component.discFormData = { mainStatType: '', mainStatValue: '', subStats: rows };
    expect(component.getDiscFormError()).not.toBe('Choose a main stat.');
  });

  it('counts a Compare substat row only once it has a type (TS-08 A7)', () => {
    // The score comes from the tab's getDiscScore, which the child receives as an input
    const scored = vi.fn((_disc: Disc): unknown => ({ score: 1 }));
    fixture.componentRef.setInput('getDiscScore', scored);
    const score = () => (component as unknown as { customDiscScore(): unknown }).customDiscScore();
    component.compareDiscSlot = 'Drive4';
    const base = {
      slot: 'Drive4' as const,
      set: 'Woodpecker Electro',
      rarity: 'S' as const,
      level: 15,
      mainStat: { type: 'CRIT_DMG' as const, value: 48 },
      lock: false,
    };
    const typed = [
      { type: 'CRIT_Rate' as const, value: 9.6 },
      { type: 'ATK%' as const, value: 3 },
      { type: 'PEN' as const, value: 9 },
    ];
    component.compareCustomDisc = { ...base, subStats: [...typed, { type: '', value: 4.8 }] };
    expect(score()).toBeNull();
    expect(scored).not.toHaveBeenCalled();

    component.compareCustomDisc = { ...base, subStats: [...typed, { type: 'HP%', value: 4.8 }] };
    expect(score()).toEqual({ score: 1 });
    expect(scored.mock.calls[0][0].subStats.map((s) => s.type)).toEqual(['CRIT_Rate', 'ATK%', 'PEN', 'HP%']);
  });

  it('reads a comma as the decimal point in the disc and compare forms, and keeps the typed compare text (BUG-32)', () => {
    component.discFormData = { ...component.discFormData, subStats: emptyRows() };
    component.setDiscFormSubStat(0, { type: 'ATK', value: '4,8' });
    component.validateAndFormatSubStat(0);
    expect(component.discFormData.subStats[0]).toEqual({ type: 'ATK', value: 4.8 });

    component.compareDiscSlot = 'Drive4';
    component.compareCustomDisc = {
      slot: 'Drive4',
      set: 'Woodpecker Electro',
      rarity: 'S',
      level: 15,
      mainStat: { type: 'ATK%', value: 0 },
      subStats: [],
      lock: false,
    };
    const typed = () =>
      (component as unknown as { compareValueText: Partial<Record<number, string>> }).compareValueText;
    expect(typed()).toEqual({});
    component.onCompareSubstatValueInput(1, '4,');
    expect(component.compareCustomDisc?.subStats?.[1].value).toBe(4);
    component.onCompareSubstatValueInput(1, '4,8');
    expect(component.compareCustomDisc?.subStats?.[1].value).toBe(4.8);
    expect(typed()).toEqual({ 1: '4,8' });
    component.onCompareSubstatValueInput(2, '9.6');
    component.onCompareSubstatValueBlur(1);
    expect(typed()).toEqual({ 2: '9.6' });
    expect(component.compareCustomDisc?.subStats?.[1].value).toBe(4.8);

    component.closeCompareModal();
    expect(typed()).toEqual({});

    component.onCompareSubstatValueInput(0, '3,');
    fixture.componentRef.setInput('selectedBuild', {
      equippedDiscs: { Drive4: disc('d4', 'Drive4') },
    } as unknown as AgentBuild);
    component.openCompareModal('Drive4');
    expect(component.compareDiscSlot).toBe('Drive4');
    expect(typed()).toEqual({});
  });

  it('replaces the new loadout discs when one is added or removed', async () => {
    const discService = TestBed.inject(DiscService);
    vi.spyOn(discService, 'addDisc').mockResolvedValue();
    const first = disc('d1', 'Drive1');
    fixture.componentRef.setInput('selectedBuild', {
      id: 'b1',
      agentId: '1011',
      equippedDiscs: {},
    } as unknown as AgentBuild); // only these fields are read
    component.newLoadoutDiscs = deepFreeze({ Drive1: first });
    component.showCreateEmptyForm = true;
    component.loadoutCreationSlot = 'Drive2';
    component.selectedDiscSlot = 'Drive2';
    component.selectedDiscSetForCreation = { name: 'Swing Jazz' } as DiscSet;
    component.discFormData = {
      mainStatType: '',
      mainStatValue: '',
      subStats: [
        { type: 'CRIT_Rate', value: '4.8' },
        { type: 'CRIT_DMG', value: '9.6' },
        { type: 'PEN', value: '18' },
        { type: 'HP%', value: '6' },
      ],
    };

    await component.createAndEquipDisc();

    expect(Object.keys(component.newLoadoutDiscs)).toEqual(['Drive1', 'Drive2']);
    expect(Object.values(component.newLoadoutDiscs)[0]).toBe(first);
    expect(component.newLoadoutDiscs).toEqual({
      Drive1: first,
      Drive2: expect.objectContaining({ set: 'Swing Jazz' }),
    });

    deepFreeze(component.newLoadoutDiscs);
    component.removeDiscFromNewLoadout('Drive1', new Event('click'));
    expect(Object.keys(component.newLoadoutDiscs)).toEqual(['Drive2']);
  });
  // Slice 4.9a: canceling the disc picker returns to Compare or to the disc form when one of them opened it for a set
  // change, with what was entered; otherwise it ends the flow that opened it, so the next picker starts clean
  describe('canceling the disc picker', () => {
    const woodpecker = { id: '1', name: 'Woodpecker Electro', bonuses: [] } as DiscSet;
    const swingJazz = { id: '2', name: 'Swing Jazz', bonuses: [] } as DiscSet;
    const withDisc = () =>
      ({ id: 'b1', agentId: '1011', equippedDiscs: { Drive4: disc('d4', 'Drive4') } }) as unknown as AgentBuild; // only these fields are read

    it('from Compare, returns to Compare with its values; once Compare closes, the next set opens the disc form', () => {
      fixture.componentRef.setInput('selectedBuild', withDisc());
      component.openCompareModal('Drive4');
      const opened = component.compareCustomDisc;
      if (!opened) throw new Error('Compare should hold a custom disc');
      component.compareCustomDisc = { ...opened, level: 12 };
      component.openCompareDiscPicker();
      component.closeDiscPicker();
      expect(component.showCompareModal).toBe(true);
      expect(component.compareDiscSlot).toBe('Drive4');
      expect(component.compareCustomDisc?.level).toBe(12);
      expect(component.pickerReturnFocus).toBe(true); // "Change Set" takes focus again

      component.closeCompareModal();
      component.openDiscPicker('Drive1');
      component.selectDiscSet(swingJazz);
      expect(component.showCompareModal).toBe(false);
      expect(component.showDiscForm).toBe(true);
    });

    it('after a Loadouts slot, the slot is cleared', () => {
      fixture.componentRef.setInput('selectedBuild', withDisc());
      component.showCreateEmptyForm = true;
      component.openDiscPickerForLoadout('Drive2');
      expect(component.loadoutCreationSlot).toBe('Drive2');
      component.closeDiscPicker();
      expect(component.loadoutCreationSlot).toBeNull();
    });

    it("from a disc form's set change, returns to the form with what was entered", () => {
      fixture.componentRef.setInput('selectedBuild', withDisc());
      fixture.componentRef.setInput('referenceDiscSets', [woodpecker, swingJazz]);
      component.openDiscEdit('Drive4');
      component.discFormData = { ...component.discFormData, mainStatValue: '2000' };
      component.openDiscPickerWithoutClosingForm();
      component.closeDiscPicker();
      expect(component.showDiscForm).toBe(true);
      expect(component.isEditMode).toBe(true);
      expect(component.selectedDiscSlot).toBe('Drive4');
      expect(component.discFormData.mainStatValue).toBe('2000');
      expect(component.pickerReturnFocus).toBe(true);
    });

    it('after the disc form is closed, the next set chosen opens a new disc, not the old edit', () => {
      fixture.componentRef.setInput('selectedBuild', withDisc());
      fixture.componentRef.setInput('referenceDiscSets', [woodpecker, swingJazz]);
      component.openDiscEdit('Drive4');
      component.closeDiscForm();

      component.openDiscPicker('Drive1');
      component.selectDiscSet(swingJazz);
      expect(component.isEditMode).toBe(false);
      expect(component.editingDiscUid).toBeNull();
      expect(component.discFormData.mainStatType).toBe('');
    });

    it('keeps the Compare flow when a set is chosen', () => {
      fixture.componentRef.setInput('selectedBuild', withDisc());
      component.openCompareModal('Drive4');
      component.openCompareDiscPicker();
      component.selectDiscSet(swingJazz);
      expect(component.showCompareModal).toBe(true);
      expect(component.compareCustomDisc?.set).toBe('Swing Jazz');
    });
  });
});
