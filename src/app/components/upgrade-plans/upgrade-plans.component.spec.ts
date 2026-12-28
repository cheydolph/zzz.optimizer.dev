import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import type { Agent } from '../../models/agent.model';
import type { UpgradePlan } from '../../models/upgrade-plan.model';
import { AgentService } from '../../services/agent.service';
import { BuildService } from '../../services/build.service';
import { DataFileService } from '../../services/data-file.service';
import { DiscSetService } from '../../services/disc-set.service';
import { NotificationService } from '../../services/notification.service';
import { UpgradePlanService } from '../../services/upgrade-plan.service';
import { UpgradePlansComponent } from './upgrade-plans.component';

// BUG-14 (slice 4.6b): the plan editor edits a copy, so unsaved edits never reach the stored plan that scoring
// reads; Save writes the copy back, and later edits do not reach the saved plan either. Emitted plans are
// deep-frozen, so an in-place write to one throws.
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

describe('UpgradePlansComponent copy-on-edit (BUG-14)', () => {
  let plans: UpgradePlanService;
  let component: UpgradePlansComponent;
  const agents = [
    { id: '1091', name: 'Miyabi' },
    { id: '1011', name: 'Anby' },
  ] as Agent[]; // only id and name are read

  const notifications = { success: () => undefined, error: () => undefined, warning: () => undefined };
  // Built in an injection context without a template, as before; it gets the same root plan service as the test
  const createComponent = () => {
    const created = TestBed.runInInjectionContext(() => new UpgradePlansComponent());
    created.ngOnInit();
    return created;
  };

  beforeEach(() => {
    localStorage.clear();
    const dataFiles = { load: async () => ({ agents: {} }) } as unknown as DataFileService;
    const builds = { clearMissingPlanLinks: async () => undefined } as unknown as BuildService; // no builds here
    TestBed.configureTestingModule({
      providers: [
        { provide: DataFileService, useValue: dataFiles },
        { provide: NotificationService, useValue: notifications },
        { provide: BuildService, useValue: builds },
        { provide: AgentService, useValue: { agents$: of(agents) } },
        { provide: DiscSetService, useValue: { discSets$: of([]) } },
        { provide: ChangeDetectorRef, useValue: { markForCheck: () => undefined } },
      ],
    });
    plans = TestBed.inject(UpgradePlanService);
    plans.plans$.subscribe(deepFreeze);
    component = createComponent();
  });

  afterEach(() => component.ngOnDestroy());

  const edit = () => {
    component.setSubstatPriority('Drive1', 'ATK%', 'Essential');
    component.toggleMainStatPreference('Drive4', 'ATK%');
    component.setBreakpoint('atk', 'min', '1234');
    component.resetBreakpoint('hp');
  };

  it('sorts a copy of the agents, not the array the agent service shares', () => {
    expect(agents.map((a) => a.id)).toEqual(['1091', '1011']);
    expect(component.referenceAgents.map((a) => a.id)).toEqual(['1011', '1091']);
  });

  it('keeps unsaved edits out of the stored plan, saves them on Save, and keeps later edits out again', async () => {
    const created = await plans.createPlan('1011', 'Plan');
    const untouched = structuredClone(plans.getPlanById(created.id));
    component.selectPlan(plans.getPlanById(created.id) as UpgradePlan);

    edit();
    expect(plans.getPlanById(created.id)).toEqual(untouched);

    component.savePlan();
    const saved = plans.getPlanById(created.id) as UpgradePlan;
    expect(saved.substatPriorities).toEqual(expect.objectContaining({ Drive1: { 'ATK%': 'Essential' } }));
    expect(saved.mainStatPreferences.Drive4).toEqual({ 'ATK%': 'Not Acceptable' });
    expect(saved.customBreakpoints).toEqual(expect.objectContaining({ atk: { min: 1234, optimal: 0 } }));

    const savedCopy = structuredClone(saved);
    component.setSubstatPriority('Drive2', 'CRIT_Rate', 'Essential');
    component.setBreakpoint('atk', 'optimal', '9999');
    expect(plans.getPlanById(created.id)).toEqual(savedCopy);
  });

  it('edits a copy of a newly created plan too', async () => {
    component.newPlanName = 'New';
    component.newPlanAgentId = '1011';
    await component.createNewPlan();
    const stored = plans.getPlans()[0];
    const untouched = structuredClone(stored);

    expect(component.selectedPlan).not.toBe(stored);
    edit();
    expect(plans.getPlans()[0]).toEqual(untouched);
  });

  // Slice 4.6b drafts: unsaved edits survive a plan switch and the editor's destroy and re-create (a tab switch),
  // the plan that was open re-opens, and the unsaved-changes cue follows the edits and Save
  it("keeps each plan's unsaved draft through a plan switch and a tab switch, and re-opens the last plan", async () => {
    const a = await plans.createPlan('1011', 'A');
    const b = await plans.createPlan('1011', 'B');
    const storedA = structuredClone(plans.getPlanById(a.id));
    component.selectPlan(plans.getPlanById(a.id) as UpgradePlan);
    edit();
    expect(component.hasUnsavedEdits(a.id)).toBe(true);
    component.selectPlan(plans.getPlanById(b.id) as UpgradePlan);
    expect(component.hasUnsavedEdits(b.id)).toBe(false);
    component.toggleMainStatPreference('Drive5', 'ATK%');

    component.ngOnDestroy();
    component = createComponent();
    expect(component.selectedPlan?.id).toBe(b.id);
    expect(component.getMainStatPreference('Drive5', 'ATK%')).toBe('Not Acceptable');
    component.selectPlan(plans.getPlanById(a.id) as UpgradePlan);
    expect(component.getSubstatPriority('Drive1', 'ATK%')).toBe('Essential');
    expect(component.hasUnsavedEdits(a.id)).toBe(true);
    expect(plans.getPlanById(a.id)).toEqual(storedA);
  });

  it('clears the cue on Save and keeps edits made after it as a new unsaved draft', async () => {
    const created = await plans.createPlan('1011', 'Plan');
    component.selectPlan(plans.getPlanById(created.id) as UpgradePlan);
    component.markEdited();
    expect(component.hasUnsavedEdits(created.id)).toBe(true);
    component.savePlan();
    expect(component.hasUnsavedEdits(created.id)).toBe(false);

    component.setBreakpoint('atk', 'min', '42');
    expect(component.hasUnsavedEdits(created.id)).toBe(true);
    component.ngOnDestroy();
    component = createComponent();
    expect(component.getBreakpoint('atk', 'min')).toBe(42);
    expect(plans.getPlanById(created.id)?.customBreakpoints).toEqual(
      expect.objectContaining({ atk: { min: 0, optimal: 0 } }),
    );
  });

  it('shows the empty editor on return when the open plan was deleted', async () => {
    const created = await plans.createPlan('1011', 'Plan');
    component.selectPlan(plans.getPlanById(created.id) as UpgradePlan);
    component.confirmDeletePlan(plans.getPlanById(created.id) as UpgradePlan);
    component.deletePlan();
    component.ngOnDestroy();
    component = createComponent();
    expect(component.selectedPlan).toBeNull();
  });
  it('scrolls the editor to the top and focuses its heading when a plan opens in the stacked layout (slice 4.8c)', async () => {
    const plan = await plans.createPlan('1091', 'Stacked', '');
    const scroll = vi.fn();
    // jsdom has neither scrollIntoView nor matchMedia; both are removed again in finally
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    const setStacked = (matches: boolean) =>
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches }) });
    const fixture = TestBed.createComponent(UpgradePlansComponent);
    try {
      document.body.appendChild(fixture.nativeElement);
      fixture.detectChanges();

      setStacked(true);
      fixture.componentInstance.openPlan(plan);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(scroll).toHaveBeenCalledWith({ block: 'start' });
      expect(document.activeElement?.tagName).toBe('H2');
      expect(document.activeElement?.textContent).toContain('Stacked');

      (document.activeElement as HTMLElement).blur();
      scroll.mockClear();
      setStacked(false);
      fixture.componentInstance.openPlan(plan);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(scroll).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    } finally {
      fixture.destroy();
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      Reflect.deleteProperty(window, 'matchMedia');
    }
  });

  // BUG-26 (slice 4.9e): no disc in Drives 1 to 3 can roll its fixed main stat (flat HP, ATK, DEF) as a substat
  it('shows Main stat in place of a select for Drive 1 HP, Drive 2 ATK and Drive 3 DEF', async () => {
    const plan = await plans.createPlan('1011', 'Cells');
    const fixture = TestBed.createComponent(UpgradePlansComponent);
    try {
      fixture.componentInstance.selectPlan(plan);
      fixture.detectChanges();
      const section = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.editor-section')].find((s) =>
        s.querySelector('h3')?.textContent?.includes('Substat Priorities'),
      );
      if (!section) throw new Error('no Substat Priorities section');
      expect(section.querySelector('.section-description')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'Set priority level for each substat on each disc slot. Drives 1 to 3 always have flat HP, ATK or DEF as their main stat, and a disc never rolls its main stat as a substat, so those cells show Main stat.',
      );
      expect(section.querySelectorAll('select.substat-select').length).toBe(57);

      const fixed = [...section.querySelectorAll('.substat-fixed')];
      expect(fixed.map((f) => f.textContent?.trim())).toEqual([
        "Main stat: Drive 1 discs can't roll flat HP as a substat",
        "Main stat: Drive 2 discs can't roll flat ATK as a substat",
        "Main stat: Drive 3 discs can't roll flat DEF as a substat",
      ]);
      // Only the explanation is visually hidden; "Main stat" is the visible text
      expect(fixed.map((f) => f.querySelector('.sr-only')?.textContent?.trim().startsWith(': Drive'))).toEqual([
        true,
        true,
        true,
      ]);
      expect(
        fixed.map((f) => f.closest('.substat-item')?.querySelector('.substat-label')?.textContent?.trim()),
      ).toEqual(['HP', 'ATK', 'DEF']);
      // Each keeps its place among the ten cells of its drive, so the stats line up across the six drives
      const slots = [...section.querySelectorAll('.substat-slot')];
      expect(slots.map((s) => s.querySelectorAll('.substat-item').length)).toEqual([10, 10, 10, 10, 10, 10]);
      expect(
        slots.map((s) =>
          [...s.querySelectorAll('.substat-item')].findIndex((item) => item.querySelector('.substat-fixed')),
        ),
      ).toEqual([3, 4, 5, -1, -1, -1]);
      expect(section.querySelector('select[aria-label="Drive 1 HP priority"]')).toBeNull();
      expect(section.querySelector('select[aria-label="Drive 1 HP% priority"]')).not.toBeNull();
      expect(section.querySelector('select[aria-label="Drive 4 HP priority"]')).not.toBeNull();
      // Static text: no box is, holds or sits in a control, a focus stop or a role
      for (const f of fixed) {
        expect(f.matches('[tabindex], [role]')).toBe(false);
        expect(f.querySelector('[tabindex], [role], button, select, input, a[href]')).toBeNull();
        expect(f.closest('button, select, input, label, a[href]')).toBeNull();
      }
    } finally {
      fixture.destroy();
    }
  });

  it('refuses a priority for those three cells and keeps setting every other cell', async () => {
    const created = await plans.createPlan('1011', 'Plan');
    component.selectPlan(plans.getPlanById(created.id) as UpgradePlan);

    component.setSubstatPriority('Drive1', 'HP', 'Essential');
    component.setSubstatPriority('Drive2', 'ATK', 'Important');
    component.setSubstatPriority('Drive3', 'DEF', 'Nice');
    expect(component.hasUnsavedEdits(created.id)).toBe(false);
    expect(component.selectedPlan?.substatPriorities).toEqual({
      Drive1: {},
      Drive2: {},
      Drive3: {},
      Drive4: {},
      Drive5: {},
      Drive6: {},
    });

    component.setSubstatPriority('Drive1', 'HP%', 'Essential');
    component.setSubstatPriority('Drive2', 'HP', 'Nice');
    component.setSubstatPriority('Drive4', 'HP', 'Important');
    expect(component.selectedPlan?.substatPriorities).toEqual(
      expect.objectContaining({ Drive1: { 'HP%': 'Essential' }, Drive2: { HP: 'Nice' }, Drive4: { HP: 'Important' } }),
    );
    expect(component.hasUnsavedEdits(created.id)).toBe(true);
  });
});
