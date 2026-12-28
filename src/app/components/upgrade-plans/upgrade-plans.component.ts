import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  viewChild,
} from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { phosphorCheckBold, phosphorCopyBold, phosphorTrashBold, phosphorXBold } from '@ng-icons/phosphor-icons/bold';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { UpgradePlanService } from '../../services/upgrade-plan.service';
import { AgentService } from '../../services/agent.service';
import { DiscSetService } from '../../services/disc-set.service';
import { NotificationService } from '../../services/notification.service';
import { UpgradePlan } from '../../models/upgrade-plan.model';
import { Agent } from '../../models/agent.model';
import { DiscSet } from '../../services/disc-set.service';
import { MAIN_STAT_BY_SLOT } from '../../constants/main-stat-possibilities';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';
import { isFixedMainStatCell } from '../../utils/fixed-main-stat-cells';

/** The slots with a main stat choice (Drive 4 to 6). */
type MainStatSlot = keyof UpgradePlan['mainStatPreferences'];

/** One substat priority level of a plan. */
type SubstatPriority = UpgradePlan['substatPriorities'][string][string];
const SUBSTAT_PRIORITIES: readonly string[] = ['Essential', 'Important', 'Nice', 'Ignore'] satisfies SubstatPriority[];

function isSubstatPriority(value: string): value is SubstatPriority {
  return SUBSTAT_PRIORITIES.includes(value);
}

@Component({
  selector: 'app-upgrade-plans',
  imports: [NgIcon, FormsModule, ModalDialogDirective],
  viewProviders: [provideIcons({ phosphorCheckBold, phosphorCopyBold, phosphorTrashBold, phosphorXBold })],
  templateUrl: './upgrade-plans.component.html',
  styleUrls: ['./upgrade-plans.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UpgradePlansComponent implements OnInit, OnDestroy {
  private readonly upgradePlanService = inject(UpgradePlanService);
  private readonly agentService = inject(AgentService);
  private readonly discSetService = inject(DiscSetService);
  private readonly notificationService = inject(NotificationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);
  private readonly editorPanel = viewChild<ElementRef<HTMLElement>>('editorPanel');
  private readonly editorHeading = viewChild<ElementRef<HTMLElement>>('editorHeading');

  private destroy$ = new Subject<void>();

  // Expose Object for template use
  Object = Object;

  // Data
  plans: UpgradePlan[] = [];
  selectedPlan: UpgradePlan | null = null;
  referenceAgents: Agent[] = [];
  referenceDiscSets: DiscSet[] = [];

  // Cache
  private cachedPlansByAgent: { [agentId: string]: UpgradePlan[] } | null = null;

  // UI state
  showDeleteConfirm = false;
  planToDelete: UpgradePlan | null = null;
  showDuplicateConfirm = false;
  planToDuplicate: UpgradePlan | null = null;

  // Form data for creating new plan
  newPlanName = '';
  newPlanAgentId = '';
  newPlanDescription = '';

  // Error field highlighting
  errorFields: Set<string> = new Set();

  // Available options
  discSlots = ['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'];

  // Main stat options per slot (imported from constants to ensure accuracy)
  drive4MainStats = MAIN_STAT_BY_SLOT.Drive4;
  drive5MainStats = MAIN_STAT_BY_SLOT.Drive5;
  drive6MainStats = MAIN_STAT_BY_SLOT.Drive6;

  // All possible substats
  allSubstats = ['HP%', 'ATK%', 'DEF%', 'HP', 'ATK', 'DEF', 'CRIT_Rate', 'CRIT_DMG', 'Anomaly_Proficiency', 'PEN'];

  // Breakpoint stat keys
  breakpointStats = [
    { key: 'hp', label: 'HP', isPercentage: false },
    { key: 'atk', label: 'ATK', isPercentage: false },
    { key: 'def', label: 'DEF', isPercentage: false },
    { key: 'impact', label: 'Impact', isPercentage: false },
    { key: 'anomalyMastery', label: 'Anomaly Mastery', isPercentage: false },
    { key: 'critRate', label: 'CRIT Rate', isPercentage: true },
    { key: 'critDmg', label: 'CRIT DMG', isPercentage: true },
    { key: 'anomalyProficiency', label: 'Anomaly Proficiency', isPercentage: false },
    { key: 'pen', label: 'PEN (Flat)', isPercentage: false },
    { key: 'penRatio', label: 'PEN Ratio', isPercentage: true },
    { key: 'energyRegen', label: 'Energy Regen', isPercentage: true },
  ];

  ngOnInit() {
    // Load plans
    this.upgradePlanService.plans$.pipe(takeUntil(this.destroy$)).subscribe((plans) => {
      this.plans = plans;
      this.cachedPlansByAgent = null;
      this.cdr.markForCheck();
    });

    // Load reference data
    this.agentService.agents$.pipe(takeUntil(this.destroy$)).subscribe((agents) => {
      // Sort a copy alphabetically by name (BUG-14: the array is shared from AgentService)
      this.referenceAgents = [...agents].sort((a, b) => a.name.localeCompare(b.name));
      this.cdr.markForCheck();
    });

    this.discSetService.discSets$.pipe(takeUntil(this.destroy$)).subscribe((sets) => {
      this.referenceDiscSets = sets;
      this.cdr.markForCheck();
    });

    // Re-open the plan that was open when the editor was last shown, with its unsaved draft (slice 4.6b)
    const last = this.upgradePlanService.getSelectedStoredPlan();
    if (last) {
      this.selectedPlan = this.upgradePlanService.getDraft(last);
    }
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Plan CRUD operations

  async createNewPlan() {
    if (!this.newPlanName.trim() || !this.newPlanAgentId) {
      if (!this.newPlanName.trim()) {
        this.errorFields.add('newPlanName');
      }
      if (!this.newPlanAgentId) {
        this.errorFields.add('newPlanAgentId');
      }
      this.notificationService.warning('Please enter a plan name and select an agent', 3000);
      this.cdr.markForCheck();
      return;
    }
    this.errorFields.delete('newPlanName');
    this.errorFields.delete('newPlanAgentId');

    const plan = await this.upgradePlanService.createPlan(
      this.newPlanAgentId,
      this.newPlanName.trim(),
      this.newPlanDescription.trim(),
    );

    // Select the newly created plan
    this.openPlan(plan);

    // Show success notification
    this.notificationService.success('Upgrade plan created successfully!', 3000);

    // Reset form
    this.newPlanName = '';
    this.newPlanAgentId = '';
    this.newPlanDescription = '';
    // The plan is set after an await, outside the click's change detection pass
    this.cdr.markForCheck();
  }

  // BUG-14: the editor works on a copy of the stored plan (the service's draft for it, kept across tab switches and
  // plan switches), so unsaved edits never reach scoring; Save writes it back
  selectPlan(plan: UpgradePlan) {
    this.selectedPlan = this.upgradePlanService.getDraft(plan);
    this.upgradePlanService.selectPlan(plan);
  }

  /**
   * A plan chosen from the list or just created. Below 1200 px the editor sits under the plan list, so once it has
   * rendered it is scrolled to the top of the screen and its heading takes focus (slice 4.8c): the user sees the plan
   * they opened, and keyboard and screen reader users land where the page went.
   */
  openPlan(plan: UpgradePlan) {
    this.selectPlan(plan);
    if (!window.matchMedia?.('(max-width: 1200px)').matches) return;
    // The editor must render with this plan before it can be scrolled to (also when called after an await)
    this.cdr.markForCheck();
    afterNextRender(
      () => {
        this.editorPanel()?.nativeElement.scrollIntoView({ block: 'start' });
        this.editorHeading()?.nativeElement.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  /** Called by every edit of the open draft (the setters below and the name and description fields). */
  markEdited() {
    if (this.selectedPlan) this.upgradePlanService.markDraftEdited(this.selectedPlan.id);
  }

  hasUnsavedEdits(planId: string): boolean {
    return this.upgradePlanService.hasUnsavedEdits(planId);
  }

  savePlan() {
    if (!this.selectedPlan) return;

    try {
      // A copy again: the stored plan must not share nested objects with the draft that stays in the editor
      this.upgradePlanService.updatePlan(this.selectedPlan.id, structuredClone(this.selectedPlan));
      this.upgradePlanService.markDraftSaved(this.selectedPlan);
      this.notificationService.success('Plan saved successfully!', 3000);
    } catch (error) {
      console.error('Error saving plan:', error);
      this.notificationService.error('Failed to save plan', 4000);
    }
  }

  confirmDeletePlan(plan: UpgradePlan) {
    this.planToDelete = plan;
    this.showDeleteConfirm = true;
  }

  deletePlan() {
    if (!this.planToDelete) return;

    this.upgradePlanService.deletePlan(this.planToDelete.id);

    if (this.selectedPlan?.id === this.planToDelete.id) {
      this.selectedPlan = null;
    }

    this.showDeleteConfirm = false;
    this.planToDelete = null;
  }

  cancelDelete() {
    this.showDeleteConfirm = false;
    this.planToDelete = null;
  }

  confirmDuplicatePlan(plan: UpgradePlan) {
    this.planToDuplicate = plan;
    this.showDuplicateConfirm = true;
  }

  duplicatePlan() {
    if (!this.planToDuplicate) return;

    const duplicated = this.upgradePlanService.duplicatePlan(this.planToDuplicate.id);
    if (duplicated) {
      this.selectPlan(duplicated);
      this.notificationService.success('Plan duplicated successfully!', 3000);
    }

    this.showDuplicateConfirm = false;
    this.planToDuplicate = null;
  }

  cancelDuplicate() {
    this.showDuplicateConfirm = false;
    this.planToDuplicate = null;
  }

  // Main stat preferences

  getMainStatPreference(slot: MainStatSlot, stat: string): 'Acceptable' | 'Not Acceptable' {
    if (!this.selectedPlan) return 'Acceptable';
    return this.selectedPlan.mainStatPreferences[slot]?.[stat] || 'Acceptable';
  }

  toggleMainStatPreference(slot: MainStatSlot, stat: string) {
    if (!this.selectedPlan) return;

    if (!this.selectedPlan.mainStatPreferences[slot]) {
      this.selectedPlan.mainStatPreferences[slot] = {};
    }

    const current = this.selectedPlan.mainStatPreferences[slot][stat] || 'Acceptable';
    this.selectedPlan.mainStatPreferences[slot][stat] = current === 'Acceptable' ? 'Not Acceptable' : 'Acceptable';
    this.markEdited();
  }

  // Substat priorities

  /** For the template: a drive's fixed main stat has no priority to set, since no disc there can roll it (BUG-26). */
  protected readonly isFixedMainStatCell = isFixedMainStatCell;

  getSubstatPriority(slot: string, stat: string): string {
    if (!this.selectedPlan) return 'Ignore';
    return this.selectedPlan.substatPriorities[slot]?.[stat] || 'Ignore';
  }

  setSubstatPriority(slot: string, stat: string, priority: string) {
    // The select offers only the four levels; anything else is ignored (TS-08). A drive's fixed main stat has no
    // priority: no disc in that slot can roll it as a substat (BUG-26)
    if (!this.selectedPlan || !isSubstatPriority(priority) || isFixedMainStatCell(slot, stat)) return;

    if (!this.selectedPlan.substatPriorities[slot]) {
      this.selectedPlan.substatPriorities[slot] = {};
    }

    this.selectedPlan.substatPriorities[slot][stat] = priority;
    this.markEdited();
  }

  // Custom breakpoints

  getBreakpoint(statKey: string, field: 'min' | 'optimal'): number {
    if (!this.selectedPlan) return 0;
    return this.selectedPlan.customBreakpoints[statKey]?.[field] || 0;
  }

  setBreakpoint(statKey: string, field: 'min' | 'optimal', value: string) {
    if (!this.selectedPlan) return;

    const numValue = parseFloat(value);
    if (isNaN(numValue)) return;

    if (!this.selectedPlan.customBreakpoints[statKey]) {
      this.selectedPlan.customBreakpoints[statKey] = { min: 0, optimal: 0 };
    }

    this.selectedPlan.customBreakpoints[statKey][field] = numValue;
    this.markEdited();
  }

  resetBreakpoint(statKey: string) {
    // This would reset to the agent's default breakpoints
    // For now, just set to 0
    if (!this.selectedPlan) return;

    this.selectedPlan.customBreakpoints[statKey] = { min: 0, optimal: 0 };
    this.markEdited();
  }

  // Export/import

  exportPlans() {
    const json = this.upgradePlanService.exportPlans();
    const blob = new Blob([json], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `upgrade-plans-${Date.now()}.json`;
    a.click();
    window.URL.revokeObjectURL(url);
  }

  importPlans(event: Event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files || input.files.length === 0) return;

    const file = input.files[0];
    const reader = new FileReader();

    reader.onload = (e) => {
      try {
        // readAsText below always produces a string result
        const json = e.target?.result as string;
        const count = this.upgradePlanService.importPlans(json);
        this.notificationService.success(`Successfully imported ${count} upgrade plan(s)!`, 4000);

        // Reset input
        input.value = '';
      } catch (error) {
        console.error('Import error:', error);
        this.notificationService.error('Failed to import plans. Please check the file format.', 4000);
        input.value = '';
      }
    };

    reader.readAsText(file);
  }

  // Helper methods

  getAgentName(agentId: string): string {
    const agent = this.referenceAgents.find((a) => a.id === agentId);
    return agent?.name || 'Unknown';
  }

  getPlansByAgent(): { [agentId: string]: UpgradePlan[] } {
    if (this.cachedPlansByAgent) return this.cachedPlansByAgent;

    const grouped: { [agentId: string]: UpgradePlan[] } = {};
    this.plans.forEach((plan) => {
      if (!grouped[plan.agentId]) {
        grouped[plan.agentId] = [];
      }
      grouped[plan.agentId].push(plan);
    });

    this.cachedPlansByAgent = grouped;
    return grouped;
  }

  /** The Drive 4 to 6 rows of Main Stat Preferences, in order. */
  protected readonly mainStatSlots: readonly MainStatSlot[] = ['Drive4', 'Drive5', 'Drive6'];

  getMainStatsForSlot(slot: string): string[] {
    switch (slot) {
      case 'Drive4':
        return this.drive4MainStats;
      case 'Drive5':
        return this.drive5MainStats;
      case 'Drive6':
        return this.drive6MainStats;
      default:
        return [];
    }
  }

  trackByAgentId(_index: number, agent: Agent): string {
    return agent.id;
  }

  trackByPlanId(_index: number, plan: UpgradePlan): string {
    return plan.id;
  }

  trackByString(_index: number, value: string): string {
    return value;
  }

  trackByStatKey(_index: number, item: { key: string }): string {
    return item.key;
  }

  formatStatName(stat: string): string {
    // Format stat names for display
    return stat.replace(/_/g, ' ');
  }
}
