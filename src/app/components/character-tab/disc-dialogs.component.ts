import { NgIcon, provideIcons } from '@ng-icons/core';
import { phosphorXBold } from '@ng-icons/phosphor-icons/bold';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, debounceTime, distinctUntilChanged } from 'rxjs';
import { Agent, DiscSlot } from '../../models/agent.model';
import { Disc, MainStatType, SubStatType } from '../../models/disc.model';
import { DiscLoadout } from '../../models/disc-loadout.model';
import { DiscService } from '../../services/disc.service';
import { DiscSet } from '../../services/disc-set.service';
import { BuildService, AgentBuild } from '../../services/build.service';
import { DiscLoadoutService } from '../../services/disc-loadout.service';
import { StatCalculatorService } from '../../services/stat-calculator.service';
import { NotificationService } from '../../services/notification.service';
import { DiscRating } from '../../constants/disc-scoring';
import { DISC_MAIN_STAT_MAX, MAIN_STAT_BY_SLOT } from '../../constants/main-stat-possibilities';
import { calculateRollCount } from '../../constants/substat-rolls';
import { getDiscFormSubstatError, parseDecimalInput } from '../../utils/disc-validation';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';

/** The disc form's state; replaced as a whole on every change (never written in place), so computed() values follow it. */
interface DiscFormData {
  mainStatType: MainStatType | ''; // Only used for slots 4-6; '' until one is chosen
  mainStatValue: string | number; // Can be string for input, number for processing
  subStats: Array<{ type: SubStatType | ''; value: string | number }>; // type '' for an empty row
}

/** The Compare dialog's custom disc: openCompareModal builds it with every field; a row's type is '' until chosen. */
interface CompareDisc {
  slot: DiscSlot;
  set: string;
  rarity: Disc['rarity'];
  level: number;
  mainStat: { type: MainStatType | ''; value: number };
  subStats: Array<{ type: SubStatType | ''; value: number }>;
  lock: boolean;
}

/** A substat row with a chosen type (rows with type '' are empty, BUG-25, TS-08). */
function hasSubStatType<T extends { type: SubStatType | '' }>(row: T): row is T & { type: SubStatType } {
  return row.type !== '';
}

/** The Compare disc's substat rows with one row's type or value changed (field 'subStat-<index>-<type|value>'). */
function compareSubStatsWith(disc: CompareDisc, field: string, value: any): CompareDisc['subStats'] {
  const index = parseInt(field.split('-')[1]);
  const subField = field.split('-')[2]; // 'type' or 'value'

  const subStats = [...(disc.subStats || [])];
  while (subStats.length <= index) {
    subStats.push({ type: '', value: 0 });
  }

  if (subField === 'type') {
    subStats[index] = { ...subStats[index], type: value };
  } else if (subField === 'value') {
    subStats[index] = { ...subStats[index], value: parseDecimalInput(String(value)) || 0 };
  }
  return subStats;
}

/** A disc's score as the tab's getDiscScore returns it; `ratingClass` feeds the badge's `[class]` binding. */
interface ScoredDisc {
  score: number;
  rating: DiscRating;
  ratingClass: string;
}

/**
 * The disc dialogs of the character tab (NG-15, slice 4.10d): the disc set picker, the disc form, Compare and Loadouts.
 * It owns the new-disc form state (BL-01: every path that fills or saves a disc enters here) and stays alive with the
 * tab, so the picker's searches persist between openings as before. The tab's discs grid opens it.
 */
@Component({
  selector: 'app-disc-dialogs',
  imports: [NgIcon, FormsModule, ModalDialogDirective, DatePipe, DecimalPipe],
  viewProviders: [provideIcons({ phosphorXBold })],
  templateUrl: './disc-dialogs.component.html',
  styleUrl: './disc-dialogs.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiscDialogsComponent implements OnInit, OnDestroy {
  private readonly buildService = inject(BuildService);
  private readonly discService = inject(DiscService);
  private readonly discLoadoutService = inject(DiscLoadoutService);
  private readonly statCalculator = inject(StatCalculatorService);
  private readonly notificationService = inject(NotificationService);
  private readonly cdr = inject(ChangeDetectorRef);

  // Read through the accessors below, under the names the moved code uses
  readonly selectedBuildInput = input.required<AgentBuild | null>({ alias: 'selectedBuild' });
  readonly referenceDiscSetsInput = input.required<DiscSet[]>({ alias: 'referenceDiscSets' });
  readonly referenceAgentsInput = input.required<Agent[]>({ alias: 'referenceAgents' });
  readonly allDiscsInput = input.required<Disc[]>({ alias: 'allDiscs' });
  // The tab's computed values and scoring functions (the Compare score, the loadout previews, the bold substats)
  readonly equippedDiscScoresInput = input.required<() => { [slot: string]: ScoredDisc | null }>({
    alias: 'equippedDiscScores',
  });
  readonly getDiscScoreInput = input.required<(disc: Disc) => ScoredDisc | null>({ alias: 'getDiscScore' });
  readonly isPrioritySubstatInput = input.required<(substatType: SubStatType) => boolean>({
    alias: 'isPrioritySubstat',
  });
  readonly isArmorerAgentInput = input.required<() => boolean>({ alias: 'isArmorerAgent' });
  readonly isRuptureAgentInput = input.required<() => boolean>({ alias: 'isRuptureAgent' });

  get selectedBuild(): AgentBuild | null {
    return this.selectedBuildInput();
  }
  get referenceDiscSets(): DiscSet[] {
    return this.referenceDiscSetsInput();
  }
  get referenceAgents(): Agent[] {
    return this.referenceAgentsInput();
  }
  get allDiscs(): Disc[] {
    return this.allDiscsInput();
  }
  private get getDiscScore(): (disc: Disc) => ScoredDisc | null {
    return this.getDiscScoreInput();
  }
  protected get isPrioritySubstat(): (substatType: SubStatType) => boolean {
    return this.isPrioritySubstatInput();
  }
  // The tab's computed() signals, called by the templates as before: the getter gives the function, the call its value
  protected get equippedDiscScores(): () => { [slot: string]: ScoredDisc | null } {
    return this.equippedDiscScoresInput();
  }
  protected get isArmorerAgent(): () => boolean {
    return this.isArmorerAgentInput();
  }
  protected get isRuptureAgent(): () => boolean {
    return this.isRuptureAgentInput();
  }

  // Expose Object for template use
  Object = Object;

  /** Disc sets by name; the last entry wins, as in `DiscSetService`'s map (built from the same emitted array). */
  private readonly discSetsByName = computed(() => new Map(this.referenceDiscSets.map((s) => [s.name, s])));

  // Disc slots
  discSlots: DiscSlot[] = ['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'];

  private destroy$ = new Subject<void>();

  // Deferred callbacks (scroll-into-view, flag resets, modal
  // closes). Tracked so they can be cancelled on destroy - they capture element
  // refs and state and would otherwise run against a torn-down view if the user
  // navigates away first.
  private pendingDomTimeouts = new Set<ReturnType<typeof setTimeout>>();

  /**
   * setTimeout for deferred work, cancelled automatically on destroy.
   */
  private deferDom(fn: () => void, delay: number): ReturnType<typeof setTimeout> {
    const id = setTimeout(() => {
      this.pendingDomTimeouts.delete(id);
      fn();
    }, delay);
    this.pendingDomTimeouts.add(id);
    return id;
  }

  getEquippedDiscsCount(build: AgentBuild): number {
    return Object.keys(build.equippedDiscs).length;
  }

  // Text formatting helpers for consistent UI display
  formatStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    const formatted = statType.replace(/_/g, ' ');

    return formatted;
  }

  formatDiscSlot(slot: DiscSlot): string {
    // Convert "Drive1" to "Drive 1", "Drive2" to "Drive 2", etc.
    return slot.replace(/(\D+)(\d+)/, '$1 $2');
  }

  // Index tracking on purpose: a disc's substats and the bonus lists are rebuilt whole
  // for one build and never reorder, and their items have no stable id (a disc form row's type can be empty
  // or change while it is edited, so keying by type would recreate the row and lose input focus).
  trackBySubStatIndex(index: number, _subStat: unknown): number {
    return index;
  }

  trackByBonusIndex(index: number, _bonus: unknown): number {
    return index;
  }

  getDiscSetByName(name: string): DiscSet | undefined {
    return this.discSetsByName().get(name);
  }

  // UI state
  private readonly showDiscPickerState = signal(false);
  get showDiscPicker(): boolean {
    return this.showDiscPickerState();
  }
  set showDiscPicker(value: boolean) {
    this.showDiscPickerState.set(value);
  }
  private readonly selectedDiscSlotState = signal<DiscSlot | null>(null);
  get selectedDiscSlot(): DiscSlot | null {
    return this.selectedDiscSlotState();
  }
  set selectedDiscSlot(value: DiscSlot | null) {
    this.selectedDiscSlotState.set(value);
  }
  private readonly showCompareModalState = signal(false);
  get showCompareModal(): boolean {
    return this.showCompareModalState();
  }
  set showCompareModal(value: boolean) {
    this.showCompareModalState.set(value);
  }
  /**
   * The compare form's substat values as typed (BUG-32). While the user types, the field shows this text, not the
   * parsed number: writing the number back would turn "4." into "4" and "4,8" into "4.8" mid-entry.
   */
  protected compareValueText: Partial<Record<number, string>> = {};
  private readonly compareDiscSlotState = signal<DiscSlot | null>(null);
  get compareDiscSlot(): DiscSlot | null {
    return this.compareDiscSlotState();
  }
  set compareDiscSlot(value: DiscSlot | null) {
    this.compareDiscSlotState.set(value);
  }
  // The compare form's new disc: replaced on every change, never written in place
  private readonly compareCustomDiscState = signal<CompareDisc | null>(null);
  get compareCustomDisc(): CompareDisc | null {
    return this.compareCustomDiscState();
  }
  set compareCustomDisc(value: CompareDisc | null) {
    this.compareCustomDiscState.set(value);
  }

  // Disc Loadout modal state
  private readonly showLoadoutsModalState = signal(false);
  get showLoadoutsModal(): boolean {
    return this.showLoadoutsModalState();
  }
  set showLoadoutsModal(value: boolean) {
    this.showLoadoutsModalState.set(value);
  }
  private readonly agentLoadoutsState = signal<DiscLoadout[]>([]);
  get agentLoadouts(): DiscLoadout[] {
    return this.agentLoadoutsState();
  }
  set agentLoadouts(value: DiscLoadout[]) {
    this.agentLoadoutsState.set(value);
  }
  // One list shared by every agent (7.1.18); the service owns the cap
  readonly maxLoadouts = this.discLoadoutService.MAX_LOADOUTS;
  private readonly selectedLoadoutForPreviewState = signal<DiscLoadout | null>(null);
  get selectedLoadoutForPreview(): DiscLoadout | null {
    return this.selectedLoadoutForPreviewState();
  }
  set selectedLoadoutForPreview(value: DiscLoadout | null) {
    this.selectedLoadoutForPreviewState.set(value);
  }
  loadoutPreviewStats: any = null; // Will hold calculated stats for preview
  loadoutValidation: { isValid: boolean; missingSlots: string[]; availableSlots: string[] } | null = null;
  newLoadoutName = '';

  // Create/Save loadout flow state
  showSaveCurrentForm = false;
  showCreateEmptyForm = false;
  // Replaced on every change, never written in place
  private readonly newLoadoutDiscsState = signal<{ [slot: string]: Disc }>({});
  get newLoadoutDiscs(): { [slot: string]: Disc } {
    return this.newLoadoutDiscsState();
  }
  set newLoadoutDiscs(value: { [slot: string]: Disc }) {
    this.newLoadoutDiscsState.set(value);
  }
  loadoutCreationSlot: DiscSlot | null = null; // Track which slot we're selecting for

  // Disc creation state
  private readonly showDiscFormState = signal(false);
  get showDiscForm(): boolean {
    return this.showDiscFormState();
  }
  set showDiscForm(value: boolean) {
    this.showDiscFormState.set(value);
  }
  selectedDiscSetForCreation: DiscSet | null = null;
  editingDiscUid: string | null = null; // Track which disc is being edited
  isEditMode: boolean = false; // Track if we're editing vs creating
  private readonly discFormDataState = signal<DiscFormData>({ mainStatType: '', mainStatValue: '', subStats: [] });
  get discFormData(): DiscFormData {
    return this.discFormDataState();
  }
  set discFormData(value: DiscFormData) {
    this.discFormDataState.set(value);
  }

  // Available substat types (for dropdown options)
  availableSubStatTypes: Array<{ value: SubStatType; label: string }> = [
    { value: 'HP', label: 'HP' },
    { value: 'HP%', label: 'HP%' },
    { value: 'ATK', label: 'ATK' },
    { value: 'ATK%', label: 'ATK%' },
    { value: 'DEF', label: 'DEF' },
    { value: 'DEF%', label: 'DEF%' },
    { value: 'CRIT_Rate', label: 'CRIT Rate' },
    { value: 'CRIT_DMG', label: 'CRIT DMG' },
    { value: 'Anomaly_Proficiency', label: 'Anomaly Proficiency' },
    { value: 'PEN', label: 'PEN (Flat)' },
  ];

  // Disc picker filters
  discSearchTerm = '';
  discEffectSearchTerm = '';

  // Search subjects for debouncing
  private discSearchSubject$ = new Subject<string>();
  private discEffectSearchSubject$ = new Subject<string>();

  // Actual debounced search values (the filtered picker lists follow them)
  private readonly debouncedDiscSearch = signal('');
  private readonly debouncedDiscEffectSearch = signal('');
  /** The dialog the disc picker returns to on Cancel: the one that opened it for a set change, or none */
  private discPickerReturnTo: 'form' | 'compare' | null = null;
  /** After such a return, the dialog's "Change Set" button takes focus again (the control that opened the picker) */
  pickerReturnFocus = false;

  // Click guard flags to prevent double-clicking
  private isProcessingDiscAction = false;

  // Error field highlighting
  errorFields: Set<string> = new Set();

  // Disc management methods
  openDiscPicker(slot: DiscSlot) {
    if (!this.selectedBuild) return;
    this.selectedDiscSlot = slot;
    this.discPickerReturnTo = null;
    this.pickerReturnFocus = false;
    this.showDiscPicker = true;
    this.cdr.markForCheck();
  }

  openDiscEdit(slot: DiscSlot, event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    if (!this.selectedBuild) return;

    // Get the currently equipped disc for this slot
    const equippedDisc = this.selectedBuild.equippedDiscs[slot];
    if (!equippedDisc) return;

    // Find the disc set
    const discSet = this.referenceDiscSets.find((ds) => ds.name === equippedDisc.set);
    if (!discSet) return;

    // Set edit mode state
    this.isEditMode = true;
    this.editingDiscUid = equippedDisc.uid;
    this.selectedDiscSlot = slot;
    this.selectedDiscSetForCreation = discSet;

    // Pre-populate form data with existing disc stats
    // Always ensure we have 4 substat slots
    const existingSubStats: DiscFormData['subStats'] = equippedDisc.subStats.map((s) => ({
      type: s.type,
      value: s.value, // Keep as number for display
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '', value: '' });
    }

    this.discFormData = {
      mainStatType: equippedDisc.mainStat.type,
      mainStatValue: equippedDisc.mainStat.value, // Keep as number for display
      subStats: existingSubStats,
    };

    // Open the form directly (skip picker)
    this.showDiscForm = true;
    this.showDiscPicker = false;
    this.cdr.markForCheck();
  }

  /**
   * Cancel. A picker opened from Compare or from the disc form for a set change returns to that dialog with what was
   * entered in it; otherwise Cancel ends the flow that opened the picker (a Loadouts slot, a new disc), so the next
   * picker starts clean
   */
  closeDiscPicker() {
    this.showDiscPicker = false;
    const returnTo = this.discPickerReturnTo;
    this.discPickerReturnTo = null;
    if (returnTo === 'compare') {
      this.pickerReturnFocus = true;
      this.showCompareModal = true;
      this.cdr.markForCheck();
      return;
    }
    if (returnTo === 'form') {
      this.pickerReturnFocus = true;
      this.showDiscForm = true;
      this.cdr.markForCheck();
      return;
    }
    this.selectedDiscSlot = null;
    this.compareDiscSlot = null;
    this.compareCustomDisc = null;
    this.compareValueText = {};
    this.closeDiscForm(); // also clears loadoutCreationSlot and the hidden form's data
  }

  // Disc picker methods

  /**
   * The disc sets the picker lists, filtered by the debounced search terms.
   */
  protected readonly filteredDiscSets = computed((): DiscSet[] => {
    // OPTIMIZED: Single-pass filtering instead of 3 separate filter() calls
    const searchLower = this.debouncedDiscSearch().toLowerCase();
    const effectSearchLower = this.debouncedDiscEffectSearch().toLowerCase();

    return this.referenceDiscSets.filter((s) => {
      // Filter by set name search term (debounced)
      if (searchLower && !s.name.toLowerCase().includes(searchLower)) {
        return false;
      }

      // Filter by effect search term (debounced)
      if (effectSearchLower) {
        const hasMatchingEffect = s.bonuses.some((bonus) =>
          bonus.description.toLowerCase().includes(effectSearchLower),
        );
        if (!hasMatchingEffect) {
          return false;
        }
      }

      return true;
    });
  });

  selectDiscSet(discSet: DiscSet) {
    if (this.isProcessingDiscAction) return;
    this.discPickerReturnTo = null;
    this.pickerReturnFocus = false;

    this.selectedDiscSetForCreation = discSet;
    this.showDiscPicker = false;

    // Check if we're coming from comparison modal
    if (this.compareCustomDisc && this.compareDiscSlot) {
      // Update the disc set in comparison modal and return to it
      this.compareCustomDisc = { ...this.compareCustomDisc, set: discSet.name };
      this.showCompareModal = true;
      this.cdr.markForCheck();
      return;
    }

    this.showDiscForm = true;

    // Only reset form if we're creating a brand new disc AND form is currently empty
    // Preserve data if user is switching sets or editing
    const isFormEmpty =
      !this.discFormData.mainStatType &&
      !this.discFormData.mainStatValue &&
      this.discFormData.subStats.every((s) => !s.value || s.value === '');

    if (!this.isEditMode && isFormEmpty) {
      this.discFormData = {
        mainStatType: '',
        mainStatValue: '',
        subStats: [
          { type: '', value: '' },
          { type: '', value: '' },
          { type: '', value: '' },
          { type: '', value: '' },
        ],
      };
    }
    // If form has data, preserve it when changing sets
  }

  closeDiscForm() {
    this.showDiscForm = false;
    this.pickerReturnFocus = false;
    this.selectedDiscSetForCreation = null;
    this.isEditMode = false;
    this.editingDiscUid = null;
    this.loadoutCreationSlot = null;
    this.discFormData = {
      mainStatType: '',
      mainStatValue: '',
      subStats: [
        { type: '', value: '' },
        { type: '', value: '' },
        { type: '', value: '' },
        { type: '', value: '' },
      ],
    };
    this.cdr.markForCheck();
  }

  /**
   * Opens comparison modal for a disc
   */
  openCompareModal(slot: DiscSlot, event?: Event) {
    if (event) {
      event.stopPropagation();
    }
    if (!this.selectedBuild) return;

    const equippedDisc = this.selectedBuild.equippedDiscs[slot];
    if (!equippedDisc) return;

    this.compareDiscSlot = slot;
    this.compareValueText = {};
    this.selectedDiscSlot = slot; // Set this so disc picker works
    // Initialize with empty values like the custom disc editor
    this.compareCustomDisc = {
      slot: slot,
      set: equippedDisc.set, // Keep same set for comparison context
      rarity: 'S',
      level: 15,
      mainStat: {
        type: this.getDefaultMainStatForSlot(slot),
        value: 0,
      },
      subStats: [],
      lock: false,
    };
    this.showCompareModal = true;
    this.cdr.markForCheck();
  }

  /**
   * Closes comparison modal
   */
  closeCompareModal() {
    this.showCompareModal = false;
    this.pickerReturnFocus = false;
    this.compareDiscSlot = null;
    this.compareCustomDisc = null;
    this.compareValueText = {};
    this.cdr.markForCheck();
  }

  /**
   * Opens disc picker to change the disc set in comparison modal
   */
  openCompareDiscPicker() {
    // selectedDiscSlot is already set from openCompareModal
    // Close compare modal and open disc picker
    this.showCompareModal = false;
    this.discPickerReturnTo = 'compare';
    this.showDiscPicker = true;
    this.cdr.markForCheck();
  }

  /**
   * Replaces the current disc with the custom comparison disc
   */
  async replaceWithCustomDisc() {
    if (!this.selectedBuild || !this.compareDiscSlot || !this.compareCustomDisc) {
      return;
    }

    // Validate that custom disc has valid data
    if (!this.customDiscScore()) {
      alert('Please fill in all disc stats before replacing');
      return;
    }

    if (this.isProcessingDiscAction) return;
    this.isProcessingDiscAction = true;

    try {
      // Get the current disc to unequip it first
      const currentDisc = this.selectedBuild.equippedDiscs[this.compareDiscSlot];

      // Determine main stat based on slot
      let mainStat: { type: MainStatType; value: number };
      if (this.compareDiscSlot === 'Drive1' || this.compareDiscSlot === 'Drive2' || this.compareDiscSlot === 'Drive3') {
        // Fixed main stats for slots 1-3
        mainStat = {
          type: this.getDefaultMainStatForSlot(this.compareDiscSlot),
          value: this.getMainStatValueForSlot(this.compareDiscSlot),
        };
      } else {
        // User-provided main stat for slots 4-6 (customDiscScore above needs one, so the type is set)
        const { type, value } = this.compareCustomDisc.mainStat;
        if (!type) return;
        mainStat = { type, value };
      }

      // Create a new disc from the custom disc data; a row counts only with a type and a value (A7, TS-08)
      const newDisc: Disc = {
        uid: `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        slot: this.compareCustomDisc.slot,
        set: this.compareCustomDisc.set,
        rarity: this.compareCustomDisc.rarity || 'S',
        level: this.compareCustomDisc.level || 15,
        mainStat: mainStat,
        subStats: this.compareCustomDisc.subStats.filter(hasSubStatType).filter((s) => s.value > 0),
        lock: false,
      };

      // Calculate rolls for substats
      newDisc.subStats = newDisc.subStats.map((subStat) => ({
        ...subStat,
        rolls: calculateRollCount(subStat.type, subStat.value),
      }));

      // If there was a disc equipped, unequip it first (it will go back to inventory)
      if (currentDisc) {
        await this.discService.unequipDisc(currentDisc.uid);
      }

      // Create and equip the new disc
      await this.discService.addDisc(newDisc);
      await this.buildService.equipDisc(this.selectedBuild.id, newDisc);

      this.closeCompareModal();
      this.cdr.markForCheck(); // Trigger change detection to update UI
    } catch (error) {
      console.error('Error replacing disc:', error);
      alert('Error replacing disc. Please try again.');
    } finally {
      this.isProcessingDiscAction = false;
    }
  }

  /**
   * Handles main stat type change for comparison modal (Drive 4-6 only)
   */
  onCompareMainStatTypeChange(mainStatType: MainStatType | ''): void {
    if (!this.compareCustomDisc || !this.compareDiscSlot) return;

    // The new main stat type, its value cleared, then auto-filled for slots 4-6 (a new object, not written in place)
    if (this.compareCustomDisc.mainStat) {
      let value = 0;
      const slot = this.compareDiscSlot;
      if (mainStatType && (slot === 'Drive4' || slot === 'Drive5' || slot === 'Drive6')) {
        const maxValues = DISC_MAIN_STAT_MAX[slot];
        if (maxValues && maxValues[mainStatType] !== undefined) {
          value = maxValues[mainStatType];
        }
      }
      this.compareCustomDisc = { ...this.compareCustomDisc, mainStat: { type: mainStatType, value } };
    }

    this.cdr.markForCheck();
  }

  onCompareSubstatValueInput(index: number, text: string) {
    this.compareValueText = { ...this.compareValueText, [index]: text };
    this.updateCompareCustomDisc(`subStat-${index}-value`, text);
  }

  /** On blur the field shows the stored number again, as the disc form formats its value on blur. */
  onCompareSubstatValueBlur(index: number) {
    const { [index]: _typed, ...rest } = this.compareValueText;
    this.compareValueText = rest;
  }

  /**
   * Updates custom disc for comparison
   */
  updateCompareCustomDisc(field: string, value: any) {
    const disc = this.compareCustomDisc;
    if (!disc) return;

    // Every change builds a new disc object (and new nested objects); the current one is never written in place
    if (field.startsWith('subStat')) {
      this.compareCustomDisc = { ...disc, subStats: compareSubStatsWith(disc, field, value) };
    } else if (field === 'mainStatValue') {
      if (disc.mainStat) {
        this.compareCustomDisc = { ...disc, mainStat: { ...disc.mainStat, value: parseFloat(value) || 0 } };
      }
    } else if (field === 'mainStatType') {
      if (disc.mainStat) {
        this.compareCustomDisc = { ...disc, mainStat: { ...disc.mainStat, type: value } };
      }
    }

    this.cdr.markForCheck();
  }

  /** The compare form's four substat rows; a row not filled in yet is undefined (rows are added as they are typed in). */
  protected readonly compareSubStatRows = computed(() => {
    const rows = this.compareCustomDisc?.subStats ?? [];
    return [0, 1, 2, 3].map((i): CompareDisc['subStats'][number] | undefined => rows[i]);
  });

  /** The compare form's substat options for each of its four rows. */
  protected readonly compareSubstatOptions = computed(() =>
    [0, 1, 2, 3].map((index) => this.getAvailableCompareSubstatTypesForIndex(index)),
  );

  /**
   * Get available substat types for comparison modal at given index
   * Filters out main stat conflicts and already-selected substats
   */
  getAvailableCompareSubstatTypesForIndex(index: number): Array<{ value: SubStatType; label: string }> {
    if (!this.compareCustomDisc || !this.compareCustomDisc.mainStat) {
      return this.availableSubStatTypes;
    }

    // Use the main stat type directly without manipulation
    const mainStatBase = this.compareCustomDisc.mainStat.type;

    // Get already selected substats from OTHER positions (not current index)
    const selectedSubstats = (this.compareCustomDisc.subStats || [])
      .map((s, i) => (i !== index ? s.type : null))
      .filter((t): t is SubStatType => t !== null && t !== '');

    // Filter out main stat conflicts and already-selected substats
    return this.availableSubStatTypes.filter(
      (stat) => !this.isMainStatConflict(stat.value, mainStatBase) && !selectedSubstats.includes(stat.value),
    );
  }

  /**
   * The score for the custom comparison disc
   */
  protected readonly customDiscScore = computed(() => {
    if (!this.compareCustomDisc || !this.compareCustomDisc.mainStat) {
      return null;
    }

    // Get main stat value - for Drive 1-3, use fixed value
    let mainStatValue = this.compareCustomDisc.mainStat.value;
    if (this.compareDiscSlot === 'Drive1' || this.compareDiscSlot === 'Drive2' || this.compareDiscSlot === 'Drive3') {
      mainStatValue = this.getMainStatValueForSlot(this.compareDiscSlot);
    }

    // Check if main stat has a value (slots 4-6 hold value 0 until a type is chosen; slots 1-3 have a fixed type)
    const mainStatType = this.compareCustomDisc.mainStat.type;
    if (!mainStatValue || mainStatValue === 0 || !mainStatType) {
      return null;
    }

    // Filter out empty substats: a row counts only with a type and a value above 0 (A7, TS-08)
    const validSubStats = this.compareCustomDisc.subStats.filter(hasSubStatType).filter((s) => s.value && s.value > 0);

    // Need ALL 4 substats filled in before showing a rating
    if (validSubStats.length < 4) {
      return null;
    }

    // Create a temporary full disc object for scoring
    const tempDisc: Disc = {
      uid: 'temp-compare',
      slot: this.compareCustomDisc.slot,
      set: this.compareCustomDisc.set,
      rarity: this.compareCustomDisc.rarity || 'S',
      level: this.compareCustomDisc.level || 15,
      mainStat: {
        type: mainStatType,
        value: mainStatValue,
      },
      subStats: validSubStats,
      lock: false,
    };

    return this.getDiscScore(tempDisc);
  });

  /**
   * Opens disc picker to change set while preserving form data
   * Used when user wants to try a different disc set without losing entered stats
   */
  openDiscPickerWithoutClosingForm() {
    this.showDiscForm = false;
    this.discPickerReturnTo = 'form';
    this.showDiscPicker = true;
    // We don't clear discFormData here - it gets preserved
    // When selectDiscSet() is called, it will check if form has data and preserve it
  }

  async createAndEquipDisc() {
    if (
      !this.selectedBuild ||
      !this.selectedDiscSlot ||
      !this.selectedDiscSetForCreation ||
      this.isProcessingDiscAction
    )
      return;

    this.isProcessingDiscAction = true;

    // For slots 1-3, use fixed values. For slots 4-6, use user input
    const mainStat = this.discFormMainStat(this.selectedDiscSlot);
    if (!mainStat) {
      this.isProcessingDiscAction = false;
      return;
    }
    const { mainStatType, mainStatValue } = mainStat;

    // Validate substats: Impact and Energy_Regen cannot be disc substats
    // The form offers neither, so this guards stored or edited data only
    const invalidSubstats = this.discFormData.subStats.filter((s) => ['Impact', 'Energy_Regen'].includes(s.type));
    if (invalidSubstats.length > 0) {
      alert('Error: Impact and Energy_Regen can only be main stats (Drive 6), not substats.');
      this.isProcessingDiscAction = false;
      return;
    }

    try {
      if (this.isEditMode && this.editingDiscUid) {
        // UPDATE MODE: Modify existing disc
        const updates: Partial<Disc> = {
          set: this.selectedDiscSetForCreation.name,
          mainStat: {
            type: mainStatType,
            value: mainStatValue,
          },
          // Rows left empty are dropped instead of saved as type '' (BUG-25)
          subStats: this.discFormSubStatsForSave(),
        };

        // Update in inventory
        await this.discService.updateDisc(this.editingDiscUid, updates);

        // Get the updated disc from inventory
        const updatedDisc = this.discService.getDiscById(this.editingDiscUid);

        // A disc edited in loadout creation mode goes back into the loadout being created
        if (updatedDisc && !this.placeInNewLoadout(updatedDisc)) {
          // Normal mode: Update the build's equippedDiscs with the updated disc
          const currentDiscs = { ...this.selectedBuild.equippedDiscs };
          currentDiscs[this.selectedDiscSlot] = updatedDisc;
          await this.buildService.updateBuild(this.selectedBuild.id, {
            equippedDiscs: currentDiscs,
          });
        }
      } else {
        // CREATE MODE: Create new disc
        const newDisc: Disc = {
          uid: `${Date.now()}-${Math.random()}`,
          slot: this.selectedDiscSlot,
          set: this.selectedDiscSetForCreation.name,
          rarity: 'S',
          level: 15,
          mainStat: {
            type: mainStatType,
            value: mainStatValue,
          },
          // Rows left empty are dropped instead of saved as type '' (BUG-25)
          subStats: this.discFormSubStatsForSave(),
          lock: false,
        };

        // Add disc to inventory
        await this.discService.addDisc(newDisc);

        // In loadout creation mode the new disc goes into the loadout being created instead of being equipped
        if (!this.placeInNewLoadout(newDisc)) {
          // Normal mode: Equip it to the build
          await this.buildService.equipDisc(this.selectedBuild.id, newDisc);
        }
      }

      this.closeDiscForm();
    } catch (error) {
      console.error('Error creating/updating disc:', error);
      alert(this.discSaveErrorMessage());
    } finally {
      this.isProcessingDiscAction = false;
    }
  }

  /** The alert text when saving the disc form fails. */
  private discSaveErrorMessage(): string {
    return this.isEditMode ? 'Error updating disc' : 'Error creating disc';
  }

  /** The disc form's main stat: fixed for slots 1-3; the chosen one for 4-6, or null when none is chosen yet. */
  private discFormMainStat(slot: DiscSlot): { mainStatType: MainStatType; mainStatValue: number } | null {
    let mainStatType: MainStatType;
    let mainStatValue: number;

    if (slot === 'Drive1' || slot === 'Drive2' || slot === 'Drive3') {
      // Fixed main stats for slots 1-3
      mainStatType = this.getDefaultMainStatForSlot(slot);
      mainStatValue = this.getMainStatValueForSlot(slot);
    } else {
      // User input for slots 4-6 (getDiscFormError keeps Save disabled until one is chosen, TS-08 A2)
      const chosen = this.discFormData.mainStatType;
      if (!chosen) {
        return null;
      }
      mainStatType = chosen;
      // Convert string to number if needed
      mainStatValue =
        typeof this.discFormData.mainStatValue === 'string'
          ? parseFloat(this.discFormData.mainStatValue) || 0
          : this.discFormData.mainStatValue;
    }
    return { mainStatType, mainStatValue };
  }

  /** The form's substat rows as saved: rows left empty are dropped instead of saved as type '' (BUG-25). */
  private discFormSubStatsForSave(): Disc['subStats'] {
    return this.discFormData.subStats.filter(hasSubStatType).map((s) => {
      const value = typeof s.value === 'string' ? parseDecimalInput(s.value) || 0 : s.value;
      return {
        type: s.type,
        value: value,
        rolls: calculateRollCount(s.type, value),
      };
    });
  }

  /**
   * In loadout creation mode a saved disc goes into the loadout being created (and the slot is cleared); returns
   * whether it did. Synchronous, as the two inline blocks it replaces were.
   */
  private placeInNewLoadout(disc: Disc): boolean {
    if (this.showCreateEmptyForm && this.loadoutCreationSlot) {
      this.newLoadoutDiscs = { ...this.newLoadoutDiscs, [this.loadoutCreationSlot]: disc };
      this.loadoutCreationSlot = null; // Clear the slot
      return true;
    }
    return false;
  }

  getDefaultMainStatForSlot(slot: DiscSlot): MainStatType {
    // Discs 1-3 have fixed main stats, 4-6 are flexible
    const defaults: { [key in DiscSlot]: MainStatType } = {
      Drive1: 'HP',
      Drive2: 'ATK',
      Drive3: 'DEF',
      Drive4: 'ATK%',
      Drive5: 'Element_DMG',
      Drive6: 'ATK%',
    };
    return defaults[slot] || 'ATK%';
  }

  getMainStatValueForSlot(slot: DiscSlot): number {
    // Fixed values for slots 1-3 at level 15
    const fixedValues: { [key in DiscSlot]?: number } = {
      Drive1: 2200, // HP
      Drive2: 316, // ATK
      Drive3: 184, // DEF
    };
    return fixedValues[slot] || 0;
  }

  // Input validation and formatting methods
  /**
   * Get the base stat type from the main stat
   * Handles both fixed slots (1-3) and variable slots (4-6)
   * Returns the base type without % suffix for comparison with substats
   */
  getMainStatBaseType(): string | null {
    let mainStatType: MainStatType;

    // For Drive 1-3, use fixed main stat
    if (
      this.selectedDiscSlot === 'Drive1' ||
      this.selectedDiscSlot === 'Drive2' ||
      this.selectedDiscSlot === 'Drive3'
    ) {
      mainStatType = this.getDefaultMainStatForSlot(this.selectedDiscSlot);
    } else {
      // For Drive 4-6, use selected main stat from form
      if (!this.discFormData.mainStatType) {
        return null; // No main stat selected yet
      }
      mainStatType = this.discFormData.mainStatType;
    }

    return mainStatType;
  }

  /**
   * Check if a substat type conflicts with the main stat type
   * Handles percent vs flat distinction:
   * - ATK% main conflicts with ATK% sub (YES)
   * - ATK% main conflicts with ATK flat sub (NO)
   * - HP main conflicts with HP sub (YES)
   * - HP main conflicts with HP% sub (NO)
   */
  isMainStatConflict(substatType: SubStatType, mainStatBase: string | null): boolean {
    if (!mainStatBase) {
      return false; // No main stat selected, no conflict
    }

    // Direct match - always a conflict
    if (mainStatBase === substatType) {
      return true;
    }

    // No conflict if they're different stats entirely
    return false;
  }

  /**
   * Get available substat types for a specific substat dropdown index
   * Filters out:
   * 1. The main stat (if it matches exactly)
   * 2. Substats already selected in other dropdown positions
   */
  /** The disc form's substat options for each of its rows. */
  protected readonly discFormSubstatOptions = computed(() =>
    this.discFormData.subStats.map((_, index) => this.getAvailableSubstatTypesForIndex(index)),
  );

  getAvailableSubstatTypesForIndex(index: number): Array<{ value: SubStatType; label: string }> {
    const mainStatBase = this.getMainStatBaseType();

    // Get already selected substats from OTHER positions (not current index)
    const selectedSubstats = this.discFormData.subStats
      .map((s, i) => (i !== index ? s.type : null))
      .filter((t): t is SubStatType => t !== null && t !== '');

    // Filter out main stat conflicts and already-selected substats
    return this.availableSubStatTypes.filter(
      (stat) => !this.isMainStatConflict(stat.value, mainStatBase) && !selectedSubstats.includes(stat.value),
    );
  }

  /**
   * Why Save is disabled in the disc form, or null. The checks assume an S-rank +15 disc, which
   * every new disc is; an edited disc that is not (Enka imports bring A-rank and lower-level
   * discs) is not checked, and its empty rows are dropped on save.
   */
  getDiscFormError(): string | null {
    // A Drive 4 to 6 disc needs a main stat (slots 1 to 3 have a fixed one), TS-08 A2
    const slot = this.selectedDiscSlot;
    if ((slot === 'Drive4' || slot === 'Drive5' || slot === 'Drive6') && !this.discFormData.mainStatType) {
      return 'Choose a main stat.';
    }
    const editedDisc =
      this.isEditMode && this.editingDiscUid ? this.discService.getDiscById(this.editingDiscUid) : null;
    if (editedDisc && (editedDisc.rarity !== 'S' || editedDisc.level !== 15)) {
      return null;
    }
    return getDiscFormSubstatError(this.discFormData.subStats);
  }

  // The main stat type, with its value auto-filled for slots 4-6 (cleared otherwise)
  onMainStatTypeChange(mainStatType: MainStatType | ''): void {
    let mainStatValue: string | number = 0;

    // Only auto-fill for slots 4-6
    const slot = this.selectedDiscSlot;
    if (mainStatType && (slot === 'Drive4' || slot === 'Drive5' || slot === 'Drive6')) {
      const maxValues = DISC_MAIN_STAT_MAX[slot];
      if (maxValues && maxValues[mainStatType] !== undefined) {
        mainStatValue = maxValues[mainStatType];
      }
    }

    this.discFormData = { ...this.discFormData, mainStatType, mainStatValue };
  }

  /** Changes one substat row of the disc form (a new form object and row, never written in place). */
  setDiscFormSubStat(index: number, change: { type?: SubStatType | ''; value?: string | number }): void {
    this.discFormData = {
      ...this.discFormData,
      subStats: this.discFormData.subStats.map((s, i) => (i === index ? { ...s, ...change } : s)),
    };
  }

  // Main stat options for the current disc slot (the disc form and the compare form)
  protected readonly mainStatOptions = computed((): string[] => {
    if (!this.selectedDiscSlot) return [];
    return MAIN_STAT_BY_SLOT[this.selectedDiscSlot] || [];
  });

  validateAndFormatSubStat(index: number): void {
    const subStat = this.discFormData.subStats[index];
    if (!subStat) return;

    const value = subStat.value;
    if (typeof value === 'string') {
      // Remove any non-numeric characters except the decimal point ("." or ",", BUG-32) and the negative sign
      const cleaned = value.replace(/[^\d.,-]/g, '');
      const parsed = parseDecimalInput(cleaned);

      // Round to 1 decimal place
      this.setDiscFormSubStat(index, { value: isNaN(parsed) ? 0 : Math.round(parsed * 10) / 10 });
    }
  }

  // Debounced search handlers
  onDiscSearchChange(searchTerm: string) {
    this.discSearchSubject$.next(searchTerm);
  }

  onDiscEffectSearchChange(searchTerm: string) {
    this.discEffectSearchSubject$.next(searchTerm);
  }

  trackByDiscSetName(_index: number, discSet: DiscSet): string {
    return discSet.name;
  }

  /**
   * TrackBy function for loadouts list - prevents unnecessary DOM recreation
   */
  trackByLoadoutId(_index: number, loadout: DiscLoadout): string {
    return loadout.id;
  }

  // Disc Loadout Methods

  /**
   * Open the disc loadouts modal
   */
  openDiscLoadoutsModal(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Loadouts are shared across all agents; read fresh, as an import may have replaced the list
    this.agentLoadouts = this.discLoadoutService.getAllLoadouts();
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.showLoadoutsModal = true;

    this.cdr.markForCheck();
  }

  /**
   * Close the loadouts modal
   */
  closeLoadoutsModal(): void {
    this.showLoadoutsModal = false;
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.showSaveCurrentForm = false;
    this.showCreateEmptyForm = false;
    this.newLoadoutDiscs = {};
    this.loadoutCreationSlot = null;

    this.cdr.markForCheck();
  }

  /**
   * Start the "Save Current" flow
   */
  startSaveCurrentLoadout(): void {
    this.showSaveCurrentForm = true;
    this.showCreateEmptyForm = false;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.newLoadoutDiscs = {};
    this.selectedLoadoutForPreview = null;
    this.cdr.markForCheck();
  }

  /**
   * Cancel the "Save Current" flow
   */
  cancelSaveCurrentLoadout(): void {
    this.showSaveCurrentForm = false;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.cdr.markForCheck();
  }

  /**
   * Confirm and save current disc configuration as a new loadout
   */
  confirmSaveCurrentLoadout(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Validate name
    if (!this.newLoadoutName || this.newLoadoutName.trim().length === 0) {
      this.errorFields.add('newLoadoutName');
      this.notificationService.warning('Please enter a name for this loadout');
      this.cdr.markForCheck();
      return;
    }
    this.errorFields.delete('newLoadoutName');

    // Check if the shared loadout list is full
    if (!this.discLoadoutService.canAddLoadout()) {
      this.notificationService.warning(
        `Maximum of ${this.discLoadoutService.MAX_LOADOUTS} loadouts reached. Please delete an existing loadout first.`,
      );
      return;
    }

    // Check if current build has any discs equipped
    const equippedDiscs = this.selectedBuild.equippedDiscs || {};
    if (Object.keys(equippedDiscs).length === 0) {
      this.notificationService.warning('No discs equipped. Please equip at least one disc before saving a loadout.');
      return;
    }

    // Save the loadout
    const loadout = this.discLoadoutService.saveLoadout(this.newLoadoutName, equippedDiscs);

    if (loadout) {
      // Refresh the loadout list
      this.agentLoadouts = this.discLoadoutService.getAllLoadouts();
      this.newLoadoutName = '';
      this.showSaveCurrentForm = false;
      this.notificationService.success(`Loadout "${loadout.name}" saved successfully!`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to save loadout. Please try again.');
    }
  }

  /**
   * Start the "Create Empty" flow
   */
  startCreateEmptyLoadout(): void {
    this.showCreateEmptyForm = true;
    this.showSaveCurrentForm = false;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.newLoadoutDiscs = {};
    this.selectedLoadoutForPreview = null;
    this.cdr.markForCheck();
  }

  /**
   * Cancel the "Create Empty" flow
   */
  cancelCreateEmptyLoadout(): void {
    this.showCreateEmptyForm = false;
    this.newLoadoutName = '';
    this.errorFields.delete('newLoadoutName'); // a reopened form starts without the old error
    this.newLoadoutDiscs = {};
    this.cdr.markForCheck();
  }

  /**
   * Open disc picker for a specific slot when creating an empty loadout
   */
  openDiscPickerForLoadout(slot: DiscSlot): void {
    // Store which slot we're selecting for
    this.loadoutCreationSlot = slot;

    // Open the existing disc picker
    this.openDiscPicker(slot);
  }

  /**
   * Edit an existing disc in the loadout being created
   */
  openLoadoutDiscEdit(slot: DiscSlot, event?: Event): void {
    if (event) event.stopPropagation();

    // Get the disc for this slot in the new loadout
    const existingDisc = this.newLoadoutDiscs[slot];
    if (!existingDisc) return;

    // Find the disc set
    const discSet = this.referenceDiscSets.find((ds) => ds.name === existingDisc.set);
    if (!discSet) return;

    // Set edit mode state
    this.isEditMode = true;
    this.editingDiscUid = existingDisc.uid;
    this.selectedDiscSlot = slot;
    this.selectedDiscSetForCreation = discSet;
    this.loadoutCreationSlot = slot; // Keep track that we're in loadout mode

    // Pre-populate form data with existing disc stats
    const existingSubStats: DiscFormData['subStats'] = existingDisc.subStats.map((s) => ({
      type: s.type,
      value: s.value,
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '', value: '' });
    }

    this.discFormData = {
      mainStatType: existingDisc.mainStat.type,
      mainStatValue: existingDisc.mainStat.value,
      subStats: existingSubStats,
    };

    // Open the form directly (skip picker)
    this.showDiscForm = true;
    this.showDiscPicker = false;
    this.cdr.markForCheck();
  }

  /**
   * Remove a disc from the new loadout being created
   */
  removeDiscFromNewLoadout(slot: string, event: Event): void {
    event.stopPropagation();
    const remaining = { ...this.newLoadoutDiscs };
    delete remaining[slot];
    this.newLoadoutDiscs = remaining;
    this.cdr.markForCheck();
  }

  /**
   * Confirm and create the empty loadout with selected discs
   */
  confirmCreateEmptyLoadout(): void {
    if (!this.selectedBuild) {
      return;
    }

    // Validate name
    if (!this.newLoadoutName || this.newLoadoutName.trim().length === 0) {
      this.errorFields.add('newLoadoutName');
      this.notificationService.warning('Please enter a name for this loadout');
      this.cdr.markForCheck();
      return;
    }
    this.errorFields.delete('newLoadoutName');

    // Check if the shared loadout list is full
    if (!this.discLoadoutService.canAddLoadout()) {
      this.notificationService.warning(
        `Maximum of ${this.discLoadoutService.MAX_LOADOUTS} loadouts reached. Please delete an existing loadout first.`,
      );
      return;
    }

    // Check if at least one disc is selected
    if (Object.keys(this.newLoadoutDiscs).length === 0) {
      this.notificationService.warning('Please select at least one disc for this loadout.');
      return;
    }

    // Save the loadout
    const loadout = this.discLoadoutService.saveLoadout(this.newLoadoutName, this.newLoadoutDiscs);

    if (loadout) {
      // Refresh the loadout list
      this.agentLoadouts = this.discLoadoutService.getAllLoadouts();
      this.newLoadoutName = '';
      this.newLoadoutDiscs = {};
      this.showCreateEmptyForm = false;
      this.notificationService.success(`Loadout "${loadout.name}" created successfully!`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to create loadout. Please try again.');
    }
  }

  /**
   * Preview a loadout before applying
   */
  previewLoadout(loadout: DiscLoadout): void {
    if (!this.selectedBuild) {
      return;
    }

    this.selectedLoadoutForPreview = loadout;

    // Validate loadout (check if discs still exist)
    this.loadoutValidation = this.discLoadoutService.validateLoadout(loadout, this.allDiscs);

    // Get the agent object for stat calculation
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    if (!agent) {
      console.error('[DiscLoadout] Could not find agent:', this.selectedBuild.agentId);
      this.loadoutPreviewStats = null;
      this.cdr.markForCheck();
      return;
    }

    // Set all discs from loadout as enabled
    const enabledDiscs: { [slot: string]: boolean } = {};
    Object.keys(loadout.equippedDiscs).forEach((slot) => {
      enabledDiscs[slot] = true;
    });

    // Calculate stats for this loadout
    this.loadoutPreviewStats = this.statCalculator.calculateFinalStats(
      agent,
      this.selectedBuild.level,
      this.selectedBuild.equippedWEngine || null,
      loadout.equippedDiscs,
      this.selectedBuild.mindscapeLevel,
      this.selectedBuild.wEngineRefinement,
      this.selectedBuild.includeWEngineBonuses !== false,
      this.selectedBuild.includeMindscapeBonuses !== false,
      this.selectedBuild.includePassiveBonuses !== false,
      enabledDiscs,
      this.selectedBuild.includeSetBonuses !== false,
      this.selectedBuild.include4pcBonuses !== false,
    );

    this.cdr.markForCheck();
  }

  /**
   * Clear loadout preview
   */
  clearLoadoutPreview(): void {
    this.selectedLoadoutForPreview = null;
    this.loadoutPreviewStats = null;
    this.loadoutValidation = null;

    this.cdr.markForCheck();
  }

  /**
   * Apply a loadout to the current build
   */
  async applyLoadout(loadout: DiscLoadout): Promise<void> {
    if (!this.selectedBuild) {
      return;
    }

    // Validate loadout first
    const validation = this.discLoadoutService.validateLoadout(loadout, this.allDiscs);

    // Show warning if some discs are missing
    if (!validation.isValid) {
      const confirmed = confirm(
        `Warning: ${validation.missingSlots.length} disc(s) from this loadout are missing from your inventory.\n\n` +
          `Missing slots: ${validation.missingSlots.join(', ')}\n\n` +
          `Available discs will be equipped. Continue?`,
      );

      if (!confirmed) {
        return;
      }
    }

    // Apply available discs only
    const discsToEquip: { [slot: string]: Disc } = {};
    validation.availableSlots.forEach((slot) => {
      if (loadout.equippedDiscs[slot]) {
        discsToEquip[slot] = loadout.equippedDiscs[slot];
      }
    });

    // First, unequip all current discs
    const currentSlots = Object.keys(this.selectedBuild.equippedDiscs || {});
    for (const slot of currentSlots) {
      await this.buildService.unequipDisc(this.selectedBuild.id, slot);
    }

    // Then equip the loadout discs
    for (const disc of Object.values(discsToEquip)) {
      await this.buildService.equipDisc(this.selectedBuild.id, disc);
    }

    // Close modal first (deferred to ensure it happens after async operations)
    this.deferDom(() => {
      this.closeLoadoutsModal();

      // Show success message with toast notification AFTER modal closes
      if (!validation.isValid) {
        this.notificationService.warning(
          `Loadout applied with warnings: ${validation.availableSlots.length} disc(s) equipped, ${validation.missingSlots.length} skipped (missing)`,
          6000,
        );
      } else {
        this.notificationService.success(`Loadout "${loadout.name}" applied successfully!`);
      }
    }, 0);
  }

  /**
   * Delete a loadout
   */
  deleteLoadout(loadout: DiscLoadout): void {
    const confirmed = confirm(`Are you sure you want to delete the loadout "${loadout.name}"?`);

    if (!confirmed) {
      return;
    }

    const success = this.discLoadoutService.deleteLoadout(loadout.id);

    if (success) {
      // Refresh the loadout list
      this.agentLoadouts = this.discLoadoutService.getAllLoadouts();

      // Clear preview if this was the previewed loadout
      if (this.selectedLoadoutForPreview?.id === loadout.id) {
        this.clearLoadoutPreview();
      }

      this.notificationService.success(`Loadout "${loadout.name}" deleted successfully.`);
      this.cdr.markForCheck();
    } else {
      this.notificationService.error('Failed to delete loadout. Please try again.');
    }
  }

  /** Disc set counts by loadout id, for the loadout cards. */
  protected readonly loadoutSetCounts = computed(
    () => new Map(this.agentLoadouts.map((loadout) => [loadout.id, this.formatLoadoutDiscSetCounts(loadout)])),
  );

  /** Scores of the discs picked for the loadout being created, by slot. */
  protected readonly newLoadoutDiscScores = computed(() => {
    const scores: { [slot: string]: ScoredDisc | null } = {};
    for (const [slot, disc] of Object.entries(this.newLoadoutDiscs)) {
      if (disc) scores[slot] = this.getDiscScore(disc);
    }
    return scores;
  });

  /** Scores of the previewed loadout's discs, by slot. */
  protected readonly previewDiscScores = computed(() => {
    const scores: { [slot: string]: ScoredDisc | null } = {};
    for (const [slot, disc] of Object.entries(this.selectedLoadoutForPreview?.equippedDiscs ?? {})) {
      if (disc) scores[slot] = this.getDiscScore(disc);
    }
    return scores;
  });

  /**
   * Get disc set counts for a loadout (e.g., "Woodpecker x4, Hormone x2")
   */
  private formatLoadoutDiscSetCounts(loadout: DiscLoadout): string {
    const setCounts: { [setName: string]: number } = {};

    // Count each disc set
    Object.values(loadout.equippedDiscs).forEach((disc) => {
      if (disc && disc.set) {
        setCounts[disc.set] = (setCounts[disc.set] || 0) + 1;
      }
    });

    // Convert to string format: "Woodpecker x4, Hormone x2"
    return Object.entries(setCounts)
      .sort((a, b) => b[1] - a[1]) // Sort by count descending
      .map(([setName, count]) => `${setName} x${count}`)
      .join(', ');
  }

  /**
   * Whether the shared loadout list can take another loadout, and how many slots remain. The service owns the
   * limit; `agentLoadouts` is read as a dependency because it is refreshed after every save and delete.
   */
  protected readonly loadoutLimits = computed((): { canAdd: boolean; remaining: number } => {
    this.agentLoadoutsState(); // a dependency only
    if (!this.selectedBuild) {
      return { canAdd: false, remaining: 0 };
    }
    return {
      canAdd: this.discLoadoutService.canAddLoadout(),
      remaining: this.discLoadoutService.getRemainingSlots(),
    };
  });

  ngOnInit() {
    // Set up debounced search for disc set name
    this.discSearchSubject$
      .pipe(debounceTime(150), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedDiscSearch.set(searchTerm);
        this.cdr.markForCheck();
      });

    // Set up debounced search for disc effects
    this.discEffectSearchSubject$
      .pipe(debounceTime(150), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedDiscEffectSearch.set(searchTerm);
        this.cdr.markForCheck();
      });
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();

    for (const id of this.pendingDomTimeouts) {
      clearTimeout(id);
    }
    this.pendingDomTimeouts.clear();
  }
}
