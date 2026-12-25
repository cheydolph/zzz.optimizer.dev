import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  phosphorArrowUpBold,
  phosphorCaretDownBold,
  phosphorCaretRightBold,
  phosphorCheckBold,
  phosphorDotsSixVerticalBold,
  phosphorPaletteBold,
  phosphorWarningBold,
  phosphorXBold,
} from '@ng-icons/phosphor-icons/bold';
import {
  Component,
  OnInit,
  OnDestroy,
  DestroyRef,
  afterNextRender,
  ElementRef,
  NgZone,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Injector,
  computed,
  signal,
  inject,
  viewChild,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DragDropModule, CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { Subject, takeUntil, debounceTime, distinctUntilChanged, firstValueFrom } from 'rxjs';
import { Agent, DiscSlot, MindscapeData } from '../../models/agent.model';
import { WEngine } from '../../models/wengine.model';
import { Disc, MainStatType, SubStatType } from '../../models/disc.model';
import { DiscLoadout } from '../../models/disc-loadout.model';
import { AgentService } from '../../services/agent.service';
import { WEngineService } from '../../services/wengine.service';
import { DiscService } from '../../services/disc.service';
import { DbService } from '../../services/db.service';
import { DiscSetService, DiscSet } from '../../services/disc-set.service';
import {
  BuildService,
  AgentBuild,
  type DiscIndex,
  resolveBuildDiscs,
  resolveBuildsDiscs,
} from '../../services/build.service';
import { DiscLoadoutService } from '../../services/disc-loadout.service';
import { StatCalculatorService } from '../../services/stat-calculator.service';
import { ScoringService } from '../../services/scoring.service';
import { ImagePreloaderService } from '../../services/image-preloader.service';
import { DataMappingService } from '../../services/data-mapping.service';
import { DataFileService } from '../../services/data-file.service';
import { MediaQueryService } from '../../services/media-query.service';
import { DiscRating, BuildRating, FeedbackItem } from '../../constants/disc-scoring';
import { DISC_MAIN_STAT_MAX, MAIN_STAT_BY_SLOT } from '../../constants/main-stat-possibilities';
import { OptimizerComponent } from '../optimizer/optimizer.component';
// Type-only: the Enka import stack is reachable only from the import modal, so its
// implementations are fetched on demand in loadEnkaServices() instead of riding in this chunk.
import type { EnkaApiService, EnkaImportResult } from '../../services/enka-api.service';
import type { EnkaImportService, ImportComparison } from '../../services/enka-import.service';
import { UpgradePlanService } from '../../services/upgrade-plan.service';
import { LoadingService } from '../../services/loading.service';
import { NotificationService } from '../../services/notification.service';
import { UpgradePlan } from '../../models/upgrade-plan.model';
import { calculateRollCount } from '../../constants/substat-rolls';
import { UpgradePlansComponent } from '../upgrade-plans/upgrade-plans.component';
// Type-only: the ~1,700-line canvas service is reachable only from the share modal and is
// fetched on demand in loadCanvasShareService().
import type { CanvasShareImageService, ShareImageData } from '../../services/canvas-share-image.service';
import {
  getDiscFormSubstatError,
  getDiscValidationErrors,
  hasValidationErrors,
  parseDecimalInput,
} from '../../utils/disc-validation';
import { OWNING_UID_STORAGE_KEY, UID_HISTORY_STORAGE_KEY } from '../../constants/storage-keys';
import { describeUidImportError, UidImportError, UID_IMPORT_MESSAGES } from '../../utils/uid-import-errors';
import { InfoDialogComponent } from '../info-dialog/info-dialog.component';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';

/** The disc form's state; replaced as a whole on every change (never written in place), so computed() values follow it. */
interface DiscFormData {
  mainStatType: string; // Only used for slots 4-6
  mainStatValue: string | number; // Can be string for input, number for processing
  subStats: Array<{ type: string; value: string | number }>;
}

/** Whether a stored build names a disc by uid only (no embedded copy), so it renders only once the inventory is read. */
function hasUidOnlySlot(build: AgentBuild): boolean {
  return Object.keys(build.equippedDiscUids ?? {}).some((slot) => !build.equippedDiscs?.[slot]);
}

/**
 * How long an auto-closing message stays up: a second for a screen reader to start the live-region announcement, then
 * 400 ms a word (150 words a minute, a slow speech rate), so closing the dialog, which moves focus, does not cut it short.
 */
function readingTimeMs(text: string): number {
  return 1000 + text.split(/\s+/).filter(Boolean).length * 400;
}

/** A disc's score as the rating badges show it; `ratingClass` feeds the badge's `[class]` binding. */
interface ScoredDisc {
  score: number;
  rating: DiscRating;
  ratingClass: string;
}

/** One agent's build choice in the Enka import confirmation (BUG-09) */
interface EnkaBuildChoice {
  agentId: string;
  agentName: string;
  selectedId: string;
  options: { id: string; label: string }[];
}

/** An Enka import waiting in the confirmation dialog */
interface PendingEnkaImport {
  importer: EnkaImportService;
  enkaResult: EnkaImportResult;
  uid: string;
  comparison: ImportComparison;
}

@Component({
  selector: 'app-character-tab',
  imports: [
    NgIcon,
    FormsModule,
    DragDropModule,
    OptimizerComponent,
    UpgradePlansComponent,
    InfoDialogComponent,
    ModalDialogDirective,
    DatePipe,
    DecimalPipe,
  ],
  viewProviders: [
    provideIcons({
      phosphorArrowUpBold,
      phosphorCaretDownBold,
      phosphorCaretRightBold,
      phosphorCheckBold,
      phosphorDotsSixVerticalBold,
      phosphorPaletteBold,
      phosphorWarningBold,
      phosphorXBold,
    }),
  ],
  templateUrl: './character-tab.component.html',
  styleUrls: ['./character-tab.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:resize)': 'checkIfMobile()',
    '(window:keydown)': 'handleKeyboardEvent($event)',
  },
})
export class CharacterTabComponent implements OnInit, OnDestroy {
  private readonly buildService = inject(BuildService);
  private readonly agentService = inject(AgentService);
  private readonly wEngineService = inject(WEngineService);
  private readonly discService = inject(DiscService);
  private readonly discSetService = inject(DiscSetService);
  private readonly discLoadoutService = inject(DiscLoadoutService);
  private readonly statCalculator = inject(StatCalculatorService);
  private readonly scoringService = inject(ScoringService);
  private readonly imagePreloader = inject(ImagePreloaderService);
  private readonly dataMappingService = inject(DataMappingService);
  private readonly upgradePlanService = inject(UpgradePlanService);
  private readonly loadingService = inject(LoadingService);
  private readonly notificationService = inject(NotificationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly dataFiles = inject(DataFileService);
  private readonly dbService = inject(DbService);
  private readonly injector = inject(Injector);
  private readonly mediaQueries = inject(MediaQueryService);

  // Expose Object for template use
  Object = Object;

  // NG-05 (slice 4.6b): the state that displayed values are derived from is held in signals. The accessors keep
  // every existing read and write (and TypeScript's narrowing) as they were; a template or computed() that reads
  // one now tracks its signal.

  // User builds (not reference data!). The states hold builds as BuildService stores them, where a slot saved by
  // uid only has no disc object; the getters return them joined with the disc inventory (resolveBuildsDiscs), and
  // everything shown, shared, saved as a loadout or passed to updateBuild uses the joined builds.
  private readonly buildsState = signal<AgentBuild[]>([]);
  private readonly joinedBuilds = computed(() => resolveBuildsDiscs(this.buildsState(), this.discIndex()));
  get builds(): AgentBuild[] {
    return this.joinedBuilds();
  }
  set builds(value: AgentBuild[]) {
    this.buildsState.set(value);
  }
  private readonly selectedBuildState = signal<AgentBuild | null>(null);
  // Null while a slot saved by uid only waits for the inventory, so it does not flash empty at startup
  private readonly joinedSelectedBuild = computed((): AgentBuild | null => {
    const build = this.selectedBuildState();
    if (!build || (!this.discInventoryLoaded() && hasUidOnlySlot(build))) {
      return null;
    }
    return resolveBuildDiscs(build, this.discIndex());
  });
  get selectedBuild(): AgentBuild | null {
    return this.joinedSelectedBuild();
  }
  set selectedBuild(value: AgentBuild | null) {
    this.selectedBuildState.set(value);
  }

  // Active tab
  activeTab: 'builds' | 'upgrade-plans' | 'optimizer' = 'builds';

  // Available upgrade plans (stored locally for change detection)
  private readonly availablePlansState = signal<UpgradePlan[]>([]);
  get availablePlans(): UpgradePlan[] {
    return this.availablePlansState();
  }
  set availablePlans(value: UpgradePlan[]) {
    this.availablePlansState.set(value);
  }

  // Reference data for adding new builds
  private readonly referenceAgentsState = signal<Agent[]>([]);
  get referenceAgents(): Agent[] {
    return this.referenceAgentsState();
  }
  set referenceAgents(value: Agent[]) {
    this.referenceAgentsState.set(value);
  }
  private readonly referenceWEnginesState = signal<WEngine[]>([]);
  get referenceWEngines(): WEngine[] {
    return this.referenceWEnginesState();
  }
  set referenceWEngines(value: WEngine[]) {
    this.referenceWEnginesState.set(value);
  }
  private readonly referenceDiscSetsState = signal<DiscSet[]>([]);
  get referenceDiscSets(): DiscSet[] {
    return this.referenceDiscSetsState();
  }
  set referenceDiscSets(value: DiscSet[]) {
    this.referenceDiscSetsState.set(value);
  }

  // Scoring and stat reference data (breakpoints, weights, disc set effects, mindscapes) arrives after the first
  // render; true once both services' loads have settled
  private readonly referenceDataReady = signal(false);

  /** Agents by id; the first entry wins, as the `find()` lookups it replaces did. */
  protected readonly agentsById = computed(() => {
    const byId = new Map<string, Agent>();
    for (const agent of this.referenceAgents) {
      if (!byId.has(agent.id)) byId.set(agent.id, agent);
    }
    return byId;
  });

  /** Element icon by agent id: the special element's icon where the agent has one, otherwise the standard one. */
  protected readonly agentElementIcons = computed(() => {
    const icons = new Map<string, string | undefined>();
    for (const [id, agent] of this.agentsById()) {
      icons.set(
        id,
        agent.specialElementIcon
          ? this.dataMappingService.getElementIconPath(agent.specialElementIcon)
          : agent.elementIcon,
      );
    }
    return icons;
  });

  /** Disc sets by name; the last entry wins, as in `DiscSetService`'s map (built from the same emitted array). */
  private readonly discSetsByName = computed(() => new Map(this.referenceDiscSets.map((s) => [s.name, s])));

  // UI state
  showAddAgentModal = false;
  selectedAgentForAdd: Agent | null = null;
  showDiscPicker = false;
  private readonly selectedDiscSlotState = signal<DiscSlot | null>(null);
  get selectedDiscSlot(): DiscSlot | null {
    return this.selectedDiscSlotState();
  }
  set selectedDiscSlot(value: DiscSlot | null) {
    this.selectedDiscSlotState.set(value);
  }
  showShareModal = false;
  showCompareModal = false;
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
  private readonly compareCustomDiscState = signal<Partial<Disc> | null>(null);
  get compareCustomDisc(): Partial<Disc> | null {
    return this.compareCustomDiscState();
  }
  set compareCustomDisc(value: Partial<Disc> | null) {
    this.compareCustomDiscState.set(value);
  }

  // Disc Loadout modal state
  showLoadoutsModal = false;
  private readonly agentLoadoutsState = signal<DiscLoadout[]>([]);
  get agentLoadouts(): DiscLoadout[] {
    return this.agentLoadoutsState();
  }
  set agentLoadouts(value: DiscLoadout[]) {
    this.agentLoadoutsState.set(value);
  }
  // One list shared by every agent (7.1.18); the service owns the cap
  readonly maxLoadouts = this.discLoadoutService.MAX_LOADOUTS;

  // Mobile responsiveness
  readonly buildHeader = viewChild('buildHeader', { read: ElementRef });
  readonly buildsGrid = viewChild('buildsGrid', { read: ElementRef });
  isMobile: boolean = false;
  showScrollTopButton: boolean = false;
  // Whether the page is scrolled more than 300 px, as the observer in observeScrollThreshold() last reported it
  private scrolledPastThreshold = false;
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

  readonly shareCanvasRef = viewChild<ElementRef<HTMLCanvasElement>>('shareCanvas');

  // Bonus enable/disable toggles (for stat calculations)
  private readonly includeWEngineBonusesState = signal<boolean>(true);
  get includeWEngineBonuses(): boolean {
    return this.includeWEngineBonusesState();
  }
  set includeWEngineBonuses(value: boolean) {
    this.includeWEngineBonusesState.set(value);
  }
  private readonly includeMindscapeBonusesState = signal<boolean>(true);
  get includeMindscapeBonuses(): boolean {
    return this.includeMindscapeBonusesState();
  }
  set includeMindscapeBonuses(value: boolean) {
    this.includeMindscapeBonusesState.set(value);
  }
  private readonly includePassiveBonusesState = signal<boolean>(true);
  get includePassiveBonuses(): boolean {
    return this.includePassiveBonusesState();
  }
  set includePassiveBonuses(value: boolean) {
    this.includePassiveBonusesState.set(value);
  }
  private readonly includeSetBonusesState = signal<boolean>(true);
  get includeSetBonuses(): boolean {
    return this.includeSetBonusesState();
  }
  set includeSetBonuses(value: boolean) {
    this.includeSetBonusesState.set(value);
  }

  // In-game stats mode (matches in-game character screen)
  // When enabled: only base stats + W-Engine base ATK & substat + disc stats + 2pc bonuses
  private readonly inGameStatsModeState = signal<boolean>(false);
  get inGameStatsMode(): boolean {
    return this.inGameStatsModeState();
  }
  set inGameStatsMode(value: boolean) {
    this.inGameStatsModeState.set(value);
  }

  // Track failed video loads to prevent infinite error loops
  private failedVideoLoads = new Set<string>();

  // Disc creation state
  showDiscForm = false;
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

  // Disc slots
  discSlots: DiscSlot[] = ['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'];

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

  // Disc inventory (user's created discs)
  private readonly allDiscsState = signal<Disc[]>([]);
  get allDiscs(): Disc[] {
    return this.allDiscsState();
  }
  set allDiscs(value: Disc[]) {
    this.allDiscsState.set(value);
  }
  // The inventory by uid, for joining builds with their discs (a new Map per inventory change, so the joins follow)
  private readonly discIndex = computed((): DiscIndex => new Map(this.allDiscs.map((d) => [d.uid, d])));
  // Set once DiscService has read the inventory from the database
  private readonly discInventoryLoaded = signal(false);

  // Disc picker filters
  discSearchTerm = '';
  discEffectSearchTerm = '';
  discFilterSet = '';
  showOnlyUnequipped = false;

  // Search subjects for debouncing
  private discSearchSubject$ = new Subject<string>();
  private discEffectSearchSubject$ = new Subject<string>();
  private wengineSearchSubject$ = new Subject<string>();

  // Actual debounced search values (the filtered picker lists follow them)
  private readonly debouncedDiscSearch = signal('');
  private readonly debouncedDiscEffectSearch = signal('');
  private readonly debouncedWEngineSearch = signal('');

  cachedFilteredDiscs: Disc[] = [];

  // W-Engine picker (the filters are signals, bound two-way, and feed filteredWEngines)
  showWEnginePicker = false;
  wengineSearchTerm = '';
  protected readonly wengineSpecialtyFilter = signal('');
  protected readonly wengineRarityFilter = signal('');

  // Agent picker filters (multi-select for desktop), feeding filteredAgents; the sets are replaced, never changed in place
  protected readonly agentElementFilters = signal<ReadonlySet<string>>(new Set());
  protected readonly agentSpecialtyFilters = signal<ReadonlySet<string>>(new Set());
  protected readonly agentRarityFilter = signal('');
  protected readonly agentSortBy = signal('name');
  protected readonly agentSearchTerm = signal(''); // Search by agent name

  // Legacy single-select filters (for mobile dropdowns)
  protected readonly agentElementFilter = signal('');
  protected readonly agentSpecialtyFilter = signal('');

  // Assumptions notice
  showAssumptionsNotice = !localStorage.getItem('assumptionsAcknowledged');

  // Confirmation dialog
  showConfirmDialog = false;
  /** The dialog the disc picker returns to on Cancel: the one that opened it for a set change, or none */
  private discPickerReturnTo: 'form' | 'compare' | null = null;
  /** After such a return, the dialog's "Change Set" button takes focus again (the control that opened the picker) */
  pickerReturnFocus = false;
  /** Per agent with several builds, the build an Enka import updates (BUG-09); shown in the import confirmation */
  enkaBuildChoices: EnkaBuildChoice[] = [];
  /** The Enka import waiting in the confirmation, kept so a build choice can redo its comparison */
  private enkaPending: PendingEnkaImport | null = null;
  confirmDialogData: {
    title: string;
    message: string;
    confirmText: string;
    cancelText: string;
    onConfirm: () => void;
    danger?: boolean;
    /** Set when confirming would do nothing (an Enka build choice left nothing to import, BUG-09) */
    confirmDisabled?: boolean;
  } = {
    title: '',
    message: '',
    confirmText: 'Confirm',
    cancelText: 'Cancel',
    onConfirm: () => {},
  };

  // Info dialog: acknowledgement-only messages in place of alert() (native <dialog>, InfoDialogComponent)
  infoDialog: { title: string; message: string } | null = null;

  // Enka UID Import
  showEnkaImportModal = false;
  enkaUid = '';
  isImportingFromEnka = false;
  enkaImportError = '';
  enkaImportSuccess = '';
  uidHistory: Array<{ uid: string; username: string }> = [];
  showUidHistoryDropdown = false;
  private readonly UID_HISTORY_KEY = UID_HISTORY_STORAGE_KEY;
  private readonly MAX_UID_HISTORY = 10;

  private destroy$ = new Subject<void>();
  private artistCreditChange$ = new Subject<void>();

  // Deferred callbacks (scroll-into-view, share image, flag resets, modal
  // closes). Tracked so they can be cancelled on destroy - they capture element
  // refs and state and would otherwise run against a torn-down view if the user
  // navigates away first.
  private pendingDomTimeouts = new Set<ReturnType<typeof setTimeout>>();
  /** The pending auto-close of the UID import modal, cancelled when the modal closes or opens again. */
  private enkaAutoClose?: ReturnType<typeof setTimeout>;

  // Click guard flags to prevent double-clicking
  private isProcessingDiscAction = false;
  private isProcessingWEngineAction = false;
  private isProcessingAgentAction = false;

  // Error field highlighting
  errorFields: Set<string> = new Set();

  // Mindscape data from mindscape-stats.json
  private readonly mindscapeDataState = signal<MindscapeData | null>(null);
  private get mindscapeData(): MindscapeData | null {
    return this.mindscapeDataState();
  }
  private set mindscapeData(value: MindscapeData | null) {
    this.mindscapeDataState.set(value);
  }

  constructor() {
    // Scroll fires on every frame while the page scrolls; listen outside the zone (passive) so an event does not
    // start an application tick. onWindowScroll() marks the view itself when the button toggles. The observer that
    // tells it the scroll offset is created after the first render; Angular runs render hooks outside the zone, so
    // its reports do not start a tick either.
    const onScroll = () => this.onWindowScroll();
    const destroyRef = inject(DestroyRef);
    inject(NgZone).runOutsideAngular(() => window.addEventListener('scroll', onScroll, { passive: true }));
    destroyRef.onDestroy(() => window.removeEventListener('scroll', onScroll));
    afterNextRender(() => this.observeScrollThreshold(destroyRef));

    // Load mindscape data
    this.loadMindscapeData();

    // The scoring loader always resolves; the stat calculator's rejects when disc set data is missing and retries
    // on its next call, so wait for both to settle, as the methods today simply use whatever has arrived
    void Promise.allSettled([this.scoringService.ensureDataLoaded(), this.statCalculator.ensureDataLoaded()]).then(
      () => {
        this.referenceDataReady.set(true);
        // OnPush: nothing else marks the view when the data lands (the build view kept its pre-load values)
        this.cdr.markForCheck();
      },
    );
  }

  ngOnInit() {
    // Load UID history from local storage
    this.loadUidHistory();

    // Load customizations from local storage
    this.loadCustomizations();

    // Initialize mobile detection
    this.checkIfMobile();

    // Subscribe to user builds
    this.buildService.builds$.pipe(takeUntil(this.destroy$)).subscribe((builds) => {
      this.builds = builds;
      // Auto-select first build if none selected (the stored state: the joined one is null while discs load)
      if (builds.length > 0 && !this.selectedBuildState()) {
        this.selectBuild(this.builds[0]);
      }
      this.cdr.markForCheck();
    });

    // Subscribe to selected build
    this.buildService.selectedBuild$.pipe(takeUntil(this.destroy$)).subscribe(async (build) => {
      // Check if this build needs to be fixed BEFORE assigning it
      if (build) {
        // On page refresh, inGameStatsMode is always false (not persisted)
        // If build has In-Game Stats settings but toggle is off, restore full stats
        const has4pcDisabled = build.include4pcBonuses === false;
        if (has4pcDisabled && !this.inGameStatsMode) {
          // Build has In-Game Stats mode settings but toggle is off - restore full stats
          // Update the build first, which will recalculate stats and re-emit through observable
          await this.buildService.updateBuild(build.id, {
            includeWEngineBonuses: true,
            includeMindscapeBonuses: true,
            includePassiveBonuses: true,
            includeSetBonuses: true,
            include4pcBonuses: true,
          });
          // Don't process this build further - wait for the updated build to come through
          return;
        }

        // Load toggle flags normally
        this.includeWEngineBonuses = build.includeWEngineBonuses ?? true;
        this.includeMindscapeBonuses = build.includeMindscapeBonuses ?? true;
        this.includePassiveBonuses = build.includePassiveBonuses ?? true;
        this.includeSetBonuses = build.includeSetBonuses ?? true;
      }

      // Now assign the build (the computed() values that read it follow)
      this.selectedBuild = build;
      this.cdr.markForCheck();
    });

    // Subscribe to upgrade plans to keep dropdown updated
    this.upgradePlanService.plans$.pipe(takeUntil(this.destroy$)).subscribe((plans) => {
      // Store plans locally so Angular knows to update the dropdown
      // Create new array reference to ensure change detection
      this.availablePlans = [...plans];
      this.cdr.markForCheck();
    });

    // Subscribe to artist credit changes with debounce
    this.artistCreditChange$
      .pipe(
        debounceTime(800), // Wait 800ms after user stops typing
        takeUntil(this.destroy$),
      )
      .subscribe(() => {
        this.onShareOptionChange();
      });

    // Load reference agents for the "Add Agent" modal
    this.agentService.agents$.pipe(takeUntil(this.destroy$)).subscribe((agents) => {
      this.referenceAgents = agents;
      // Preload agent images
      this.preloadAgentImages(agents);
      this.cdr.markForCheck();
    });

    // Load reference W-Engines
    this.wEngineService.wEngines$.pipe(takeUntil(this.destroy$)).subscribe((wEngines) => {
      this.referenceWEngines = wEngines;
      // Preload W-Engine images
      this.preloadWEngineImages(wEngines);
      this.cdr.markForCheck();
    });

    // Load reference disc sets
    this.discSetService.discSets$.pipe(takeUntil(this.destroy$)).subscribe((discSets) => {
      this.referenceDiscSets = discSets;
      // Preload disc set images
      this.preloadDiscSetImages(discSets);
      this.cdr.markForCheck();
    });

    // Builds show their uid-only slots once the inventory has been read
    const showDiscs = () => {
      this.discInventoryLoaded.set(true);
      this.cdr.markForCheck();
    };
    // A failed read is reported by DiscService; the builds then show their embedded copies
    void this.discService.whenLoaded().then(showDiscs, showDiscs);

    // Load user disc inventory
    this.discService.discs$.pipe(takeUntil(this.destroy$)).subscribe((discs) => {
      this.allDiscs = discs;
      // Update cached filtered discs whenever inventory changes
      this.updateFilteredDiscs();
      this.cdr.markForCheck();
    });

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

    // Set up debounced search for W-Engine name
    this.wengineSearchSubject$
      .pipe(debounceTime(300), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe((searchTerm) => {
        this.debouncedWEngineSearch.set(searchTerm);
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

  async selectBuild(build: AgentBuild) {
    this.buildService.selectBuild(build);

    // Reset In-Game Stats mode when switching agents to prevent weird display behavior
    if (this.inGameStatsMode) {
      this.inGameStatsMode = false;

      // Restore full stats mode for the build
      this.includeWEngineBonuses = true;
      this.includeMindscapeBonuses = true;
      this.includePassiveBonuses = true;
      this.includeSetBonuses = true;

      await this.buildService.updateBuild(build.id, {
        includeWEngineBonuses: true,
        includeMindscapeBonuses: true,
        includePassiveBonuses: true,
        includeSetBonuses: true,
        include4pcBonuses: true,
      });

      this.cdr.markForCheck();
    }

    // Auto-scroll to agent name/build header on mobile when selecting an agent
    if (this.isMobile && this.buildHeader()) {
      this.deferDom(() => {
        this.buildHeader()?.nativeElement.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
          inline: 'nearest',
        });
      }, 100);
    }
  }

  checkIfMobile() {
    // Include tablets up to 1024px
    const wasMobile = this.isMobile;
    this.isMobile = window.innerWidth <= 1024;

    // Resize fires continuously while dragging a desktop window and on every
    // mobile URL-bar show/hide; only mark when we actually cross the breakpoint.
    if (wasMobile !== this.isMobile) {
      this.cdr.markForCheck();
    }
  }

  onWindowScroll() {
    if (!this.isMobile) return;

    // Only run change detection when the button actually toggles, not on every
    // scroll event - this component's template is large enough that a CD pass
    // per scroll frame is visible as jank on mobile.
    // PERF-18: the offset comes from the observer below; reading window.pageYOffset here forced a style and layout
    // update on every scroll event.
    if (this.scrolledPastThreshold !== this.showScrollTopButton) {
      this.showScrollTopButton = this.scrolledPastThreshold;
      this.cdr.markForCheck();
    }
  }

  // PERF-18: an empty sentinel (nothing to paint, no pointer events) covers the top 300 px of the document. It stops intersecting the viewport exactly
  // when the page is scrolled more than 300 px (at 300 px it is edge-adjacent, which still counts as intersecting),
  // the point where the former `window.pageYOffset > 300` check showed the button. The observer applies its result
  // too, because the observer reports a crossing after the scroll event that caused it.
  private observeScrollThreshold(destroyRef: DestroyRef) {
    const sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:300px;pointer-events:none';
    document.body.appendChild(sentinel);
    const observer = new IntersectionObserver((entries) => {
      // entries holds every change since the last report, oldest first; the last one is the current state
      this.scrolledPastThreshold = !entries[entries.length - 1].isIntersecting;
      this.onWindowScroll();
    });
    observer.observe(sentinel);
    destroyRef.onDestroy(() => {
      observer.disconnect();
      sentinel.remove();
    });
  }

  scrollToTop() {
    // Scroll back to the agent list rather than the very top of the page - on
    // mobile the builds grid is what the user wants to get back to, and the
    // page header above it is not worth the extra scrolling.
    const buildsGrid = this.buildsGrid();
    if (buildsGrid?.nativeElement) {
      buildsGrid.nativeElement.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
        inline: 'nearest',
      });
      return;
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // The dialog is a native modal <dialog>: showModal() moves focus to its first control and close() returns it to
  // the opener (slice 4.8a step 4)
  openAddAgentModal() {
    this.showAddAgentModal = true;
    this.selectedAgentForAdd = null;
  }

  closeAddAgentModal() {
    this.showAddAgentModal = false;
    this.selectedAgentForAdd = null;
  }

  acknowledgeAssumptions() {
    localStorage.setItem('assumptionsAcknowledged', 'true');
    this.showAssumptionsNotice = false;
    this.cdr.markForCheck();
  }

  selectAgentForAdd(agent: Agent) {
    this.selectedAgentForAdd = agent;
    this.cdr.markForCheck();
  }

  async addAgentBuild() {
    if (!this.selectedAgentForAdd || this.isProcessingAgentAction) {
      return;
    }

    // Check if this agent already has a build
    // selectedAgentForAdd was checked above; TS drops that narrowing inside the callback
    const existingBuild = this.builds.find((b) => b.agentId === this.selectedAgentForAdd!.id);
    if (existingBuild) {
      alert(`You already have a build for ${this.selectedAgentForAdd.name}. Each agent can only have one build.`);
      return;
    }

    this.isProcessingAgentAction = true;

    try {
      const newBuild = await this.buildService.createBuild(this.selectedAgentForAdd, 0);
      this.closeAddAgentModal();
      this.selectBuild(newBuild);
    } catch (error) {
      console.error('Error creating build:', error);
      alert('Error creating build');
    } finally {
      this.isProcessingAgentAction = false;
      this.cdr.markForCheck();
    }
  }

  async deleteBuild(buildId: string, event: Event) {
    event.stopPropagation();

    this.showConfirmation(
      'Delete Build',
      'Are you sure you want to delete this build? This action cannot be undone.',
      async () => {
        try {
          await this.buildService.deleteBuild(buildId);
        } catch (error) {
          console.error('Error deleting build:', error);
          alert('Error deleting build');
        }
      },
      'Delete',
      'Cancel',
    );
  }

  async onBuildDrop(event: CdkDragDrop<AgentBuild[]>) {
    if (event.previousIndex === event.currentIndex) {
      return;
    }

    // Reorder a copy (BUG-17: this.builds is the array the service emitted)
    const reordered = [...this.builds];
    moveItemInArray(reordered, event.previousIndex, event.currentIndex);

    // Update the order in the build service (its emission updates this.builds)
    await this.buildService.reorderBuilds(reordered);

    this.cdr.markForCheck();
  }

  toggleMindscape(level: number) {
    if (!this.selectedBuild) return;

    // Mindscape levels work cumulatively (M1 through M6)
    // - Clicking a level ON: activates that level and all previous levels (M1 through that level)
    // - Clicking a level OFF: deactivates that level and all higher levels (keeps lower ones)
    let newLevel: number;

    if (this.selectedBuild.mindscapeLevel >= level) {
      // Clicking an active mindscape - deselect it and all above it
      newLevel = level - 1;
    } else {
      // Clicking an inactive mindscape - select up to this level
      newLevel = level;
    }

    this.buildService.updateBuild(this.selectedBuild.id, {
      mindscapeLevel: newLevel,
    });
    this.cdr.markForCheck();
  }

  async onWEngineBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeWEngineBonuses: this.includeWEngineBonuses,
      });
      this.clearScoreCaches();
    }
  }

  async onMindscapeBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeMindscapeBonuses: this.includeMindscapeBonuses,
      });
      this.clearScoreCaches();
    }
  }

  async onPassiveBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includePassiveBonuses: this.includePassiveBonuses,
      });
      this.clearScoreCaches();
    }
  }

  async onSetBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeSetBonuses: this.includeSetBonuses,
      });
      this.clearScoreCaches();
    }
  }

  async toggleInGameStatsMode() {
    // ngModelChange fires after the value is already updated, so don't toggle again
    if (this.inGameStatsMode) {
      // In-game mode: Enable base stats + W-Engine base/substat + disc stats + 2pc only
      this.includeWEngineBonuses = false; // Disable refinement bonuses
      this.includeMindscapeBonuses = false;
      this.includePassiveBonuses = false;
      this.includeSetBonuses = true; // Enable 2pc

      if (this.selectedBuild) {
        await this.buildService.updateBuild(this.selectedBuild.id, {
          includeWEngineBonuses: false,
          includeMindscapeBonuses: false,
          includePassiveBonuses: false,
          includeSetBonuses: true,
          include4pcBonuses: false, // Disable 4pc
        });
      }
    } else {
      // Full mode: Enable all bonuses
      this.includeWEngineBonuses = true;
      this.includeMindscapeBonuses = true;
      this.includePassiveBonuses = true;
      this.includeSetBonuses = true;

      if (this.selectedBuild) {
        await this.buildService.updateBuild(this.selectedBuild.id, {
          includeWEngineBonuses: true,
          includeMindscapeBonuses: true,
          includePassiveBonuses: true,
          includeSetBonuses: true,
          include4pcBonuses: true,
        });
      }
    }

    this.clearScoreCaches();
    this.cdr.markForCheck();
  }

  isDiscEnabled(slot: DiscSlot): boolean {
    if (!this.selectedBuild) return true;
    // Default to true if not explicitly set
    return this.selectedBuild.enabledDiscs?.[slot] ?? true;
  }

  async onDiscToggle(slot: DiscSlot) {
    if (!this.selectedBuild) return;

    // Toggle the disc's enabled state (BUG-17: a new object; the stored build is not written to)
    const currentState = this.selectedBuild.enabledDiscs?.[slot] ?? true;
    const newState = !currentState;

    // Update the enabledDiscs object
    const updatedEnabledDiscs = {
      ...this.selectedBuild.enabledDiscs,
      [slot]: newState,
    };

    // Update build with new enabled state and recalculate stats
    await this.buildService.updateBuild(this.selectedBuild.id, {
      enabledDiscs: updatedEnabledDiscs,
    });
    this.clearScoreCaches();
  }

  async equipWEngine(wEngine: WEngine | undefined) {
    if (!this.selectedBuild || !wEngine) return;

    try {
      await this.buildService.equipWEngine(this.selectedBuild.id, wEngine);
    } catch (error) {
      console.error('Error equipping W-Engine:', error);
    }
  }

  async onWEngineSelect(wEngineId: string) {
    if (!this.selectedBuild || this.isProcessingWEngineAction) return;

    this.isProcessingWEngineAction = true;

    try {
      if (!wEngineId || wEngineId === '') {
        // Unequip if empty value selected
        await this.buildService.unequipWEngine(this.selectedBuild.id);

        // Wait a tick for the subscription to update
        await new Promise<void>((resolve) => this.deferDom(() => resolve(), 50));

        this.showWEnginePicker = false;
        return;
      }

      const wEngine = this.referenceWEngines.find((w) => w.id === wEngineId);
      if (wEngine) {
        await this.equipWEngine(wEngine);
        this.showWEnginePicker = false;
      }
    } finally {
      this.isProcessingWEngineAction = false;
    }
  }

  async setWEngineRefinement(level: number) {
    if (!this.selectedBuild) return;

    try {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        wEngineRefinement: level,
      });

      // Refresh the selected build
      const updatedBuild = this.buildService.getBuildById(this.selectedBuild.id);
      if (updatedBuild) {
        this.selectedBuild = updatedBuild;
      }
    } catch (error) {
      console.error('Error setting W-Engine refinement:', error);
    }
  }

  /**
   * Build types this agent has weight profiles for. Empty or single-entry means
   * there is nothing to choose between, so the pin control stays hidden.
   */
  protected readonly availableBuildTypes = computed((): string[] => {
    this.referenceDataReady();
    if (!this.selectedBuild) return [];
    return this.scoringService.getAvailableBuildTypes(this.selectedBuild.agentId);
  });

  protected readonly hasMultipleBuildTypes = computed((): boolean => this.availableBuildTypes().length > 1);

  /**
   * What scoring currently resolves to, whether pinned or auto-detected.
   * Used to show the user which profile 'Auto' actually picked.
   */
  protected readonly activeBuildType = computed((): string => {
    this.referenceDataReady();
    if (!this.selectedBuild) return 'CRIT';
    const equippedDiscs = Object.values(this.selectedBuild.equippedDiscs || {}).filter((d) => d);
    return this.scoringService.resolveBuildType(
      equippedDiscs,
      this.selectedBuild.agentId,
      this.selectedBuild.preferredBuildType,
    );
  });

  // Tap-to-reveal state for the build type explanation. Needed because `title`
  // tooltips never fire on touch devices, where this hint matters just as much.
  showBuildTypeHint = false;
  showMindscapeHint = false;
  showBuildRatingHint = false;

  /**
   * Explanatory tooltip for the build type control. Mentions auto-detection only
   * while the build is still unpinned.
   */
  protected readonly buildTypeHint = computed((): string => {
    const base = 'Disc ratings and stat weights are based on this profile.';
    return this.selectedBuild?.preferredBuildType
      ? base
      : `${base} Auto-detected from your equipped discs - select one to lock it in.`;
  });

  /**
   * Pin a scoring profile. Until the user picks one the build stays on
   * auto-detection - the UI simply highlights whatever detection resolved.
   */
  async setPreferredBuildType(buildType: string) {
    if (!this.selectedBuild) return;
    // Already pinned to this type - nothing to do. Note an unpinned build whose
    // detection matches still writes, so clicking the highlighted option commits it.
    if (this.selectedBuild.preferredBuildType === buildType) return;

    await this.buildService.updateBuild(this.selectedBuild.id, {
      preferredBuildType: buildType,
    });
    this.clearScoreCaches();
    this.cdr.markForCheck();
  }

  getSpecialtyIcon(specialty: string): string {
    const specialtyMap: { [key: string]: string } = {
      Attack: 'assets/data/images/roles/IconAttackType.webp',
      Stun: 'assets/data/images/roles/IconStun.webp',
      Anomaly: 'assets/data/images/roles/IconAnomaly.webp',
      Support: 'assets/data/images/roles/IconSupport.webp',
      Defense: 'assets/data/images/roles/IconDefense.webp',
      Rupture: 'assets/data/images/roles/IconRupture.webp',
      Armorer: 'assets/data/images/roles/IconArmorer.webp',
    };
    return specialtyMap[specialty] || 'assets/data/images/roles/IconAttackType.webp';
  }

  protected readonly filteredAgents = computed((): Agent[] => {
    const searchKey = this.agentSearchTerm().toLowerCase().trim();
    const elementFilters = this.agentElementFilters();
    const specialtyFilters = this.agentSpecialtyFilters();
    const elementFilter = this.agentElementFilter();
    const specialtyFilter = this.agentSpecialtyFilter();
    const rarityFilter = this.agentRarityFilter();

    // OPTIMIZED: Single-pass filtering with multi-select support
    const filtered = this.referenceAgents.filter((a) => {
      // Search term filter (searches name, element, specialty)
      if (searchKey) {
        const nameMatch = a.name.toLowerCase().includes(searchKey);
        const elementMatch = a.element.toLowerCase().includes(searchKey);
        const specialtyMatch = a.specialty.toLowerCase().includes(searchKey);
        if (!nameMatch && !elementMatch && !specialtyMatch) {
          return false;
        }
      }
      // Multi-select element filter (desktop) - if any selected, agent must match one of them
      if (elementFilters.size > 0 && !elementFilters.has(a.element)) {
        return false;
      }
      // Single-select element filter (mobile fallback)
      if (elementFilter && a.element !== elementFilter) {
        return false;
      }
      // Multi-select specialty filter (desktop) - if any selected, agent must match one of them
      if (specialtyFilters.size > 0 && !specialtyFilters.has(a.specialty)) {
        return false;
      }
      // Single-select specialty filter (mobile fallback)
      if (specialtyFilter && a.specialty !== specialtyFilter) {
        return false;
      }
      // Rarity filter (both desktop and mobile)
      if (rarityFilter && a.rarity !== rarityFilter) {
        return false;
      }
      return true;
    });

    return this.sortAgents(filtered);
  });

  // Toggle filter selection for desktop icon filters (a new set each time, so filteredAgents sees the change)
  toggleElementFilter(element: string): void {
    this.agentElementFilters.set(this.toggledSet(this.agentElementFilters(), element));
    this.cdr.markForCheck();
  }

  toggleSpecialtyFilter(specialty: string): void {
    this.agentSpecialtyFilters.set(this.toggledSet(this.agentSpecialtyFilters(), specialty));
    this.cdr.markForCheck();
  }

  private toggledSet(current: ReadonlySet<string>, value: string): ReadonlySet<string> {
    const next = new Set(current);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    return next;
  }

  sortAgents(agents: Agent[]): Agent[] {
    const sorted = [...agents];

    switch (this.agentSortBy()) {
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case 'element':
        sorted.sort((a, b) => a.element.localeCompare(b.element));
        break;
      case 'specialty':
        sorted.sort((a, b) => a.specialty.localeCompare(b.specialty));
        break;
      case 'rarity':
        sorted.sort((a, b) => {
          const rarityOrder: { [key: string]: number } = { S: 2, A: 1 };
          return (rarityOrder[b.rarity] || 0) - (rarityOrder[a.rarity] || 0);
        });
        break;
    }

    return sorted;
  }

  protected readonly filteredWEngines = computed((): WEngine[] => {
    // OPTIMIZED: Single-pass filtering instead of 3 sequential filters
    // Pre-compute lowercase search term outside the loop
    const searchLower = this.debouncedWEngineSearch().toLowerCase();
    const specialtyFilter = this.wengineSpecialtyFilter();
    const rarityFilter = this.wengineRarityFilter();

    const filtered = this.referenceWEngines.filter((w) => {
      if (specialtyFilter && w.specialty !== specialtyFilter) {
        return false;
      }
      if (rarityFilter && w.rarity !== rarityFilter) {
        return false;
      }
      if (
        searchLower &&
        !w.name.toLowerCase().includes(searchLower) &&
        !w.specialty.toLowerCase().includes(searchLower)
      ) {
        return false;
      }
      return true;
    });

    return filtered.sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly isWEngineSpecialtyMatch = computed((): boolean => {
    if (!this.selectedBuild || !this.selectedBuild.equippedWEngine) {
      return false;
    }

    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    if (!agent) {
      return false;
    }

    return agent.specialty === this.selectedBuild.equippedWEngine.specialty;
  });

  protected readonly wEngineRefinementBonuses = computed(() => this.computeWEngineRefinementBonuses());

  private computeWEngineRefinementBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    if (
      !this.selectedBuild ||
      !this.selectedBuild.equippedWEngine ||
      !this.selectedBuild.equippedWEngine.effect.properties
    ) {
      return [];
    }

    const refinementKey = `W${this.selectedBuild.wEngineRefinement}` as 'W1' | 'W2' | 'W3' | 'W4' | 'W5';

    return this.selectedBuild.equippedWEngine.effect.properties.map((prop) => {
      const value = prop.values[refinementKey];
      const isPercent =
        prop.type !== 'Impact' &&
        prop.type !== 'Anomaly_Proficiency' &&
        prop.type !== 'Sheer_Force' &&
        prop.type !== 'Sheer Force';

      return {
        name: prop.name,
        value: value.toFixed(1),
        isPercent: isPercent,
      };
    });
  }

  private async loadMindscapeData(): Promise<void> {
    try {
      this.mindscapeData = await this.dataFiles.load<MindscapeData>('assets/data/mindscape-stats.json');
    } catch (error) {
      console.error('Failed to load mindscape data:', error);
    }
  }

  protected readonly mindscapeBonuses = computed(() => this.computeMindscapeBonuses());

  private computeMindscapeBonuses(): Array<{
    level: number;
    name: string;
    stats: Array<{ name: string; value: string; isPercent: boolean }>;
  }> {
    if (!this.selectedBuild || this.selectedBuild.mindscapeLevel === 0) {
      return [];
    }

    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    if (!agent) {
      return [];
    }

    // Use mindscape-stats.json as the source of truth
    if (!this.mindscapeData) {
      return [];
    }

    const agentMindscapes = this.mindscapeData.mindscapes[agent.id];
    if (!agentMindscapes) {
      return [];
    }

    const result: Array<{
      level: number;
      name: string;
      stats: Array<{ name: string; value: string; isPercent: boolean }>;
    }> = [];

    // Iterate through all unlocked mindscape levels
    for (let level = 1; level <= this.selectedBuild.mindscapeLevel; level++) {
      const bonuses = agentMindscapes[level];
      if (!bonuses || bonuses.length === 0) {
        continue;
      }

      // Get the name from the first bonus (all bonuses in same level should have same name)
      const mindscapeName = bonuses[0].name || `M${level}`;

      const stats = bonuses.map((bonus) => {
        const isPercent = bonus.format === '%';

        let displayName: string;
        switch (bonus.type) {
          case 'ATK%':
            displayName = 'ATK';
            break;
          case 'HP%':
            displayName = 'HP';
            break;
          case 'DEF%':
            displayName = 'DEF';
            break;
          case 'CRIT_Rate':
            displayName = 'CRIT Rate';
            break;
          case 'CRIT_DMG':
            displayName = 'CRIT DMG';
            break;
          case 'PEN_Ratio':
            displayName = 'PEN Ratio';
            break;
          case 'Energy_Regen':
            displayName = 'Energy Regen';
            break;
          case 'Anomaly_Proficiency':
            displayName = 'Anomaly Proficiency';
            break;
          case 'Anomaly_Mastery':
            displayName = 'Anomaly Mastery';
            break;
          case 'Impact':
            displayName = 'Impact';
            break;
          default:
            displayName = bonus.type;
            break;
        }

        return {
          name: displayName,
          value: bonus.value.toFixed(1),
          isPercent: isPercent,
        };
      });

      result.push({
        level: level,
        name: mindscapeName,
        stats: stats,
      });
    }

    return result;
  }

  // Reads disc set and mindscape data through the stat calculator
  protected readonly passiveBonuses = computed(() => {
    this.referenceDataReady();
    return this.computePassiveBonuses();
  });

  private computePassiveBonuses(): Array<{
    name: string;
    value: string;
    isPercent: boolean;
  }> {
    if (!this.selectedBuild) {
      return [];
    }

    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    if (!agent || !agent.scoring?.buffs) {
      return [];
    }

    // Calculate stats WITHOUT passive bonuses AND without W-Engine refinement bonuses for display purposes
    // so the passive bonus display matches the stat calculator, which uses
    // pre-refinement stats for passive conversions
    const statsWithoutPassives = this.statCalculator.calculateFinalStats(
      agent,
      60,
      this.selectedBuild.equippedWEngine || null,
      this.selectedBuild.equippedDiscs,
      this.selectedBuild.mindscapeLevel,
      this.selectedBuild.wEngineRefinement,
      false, // includeWEngineBonuses = false (to exclude refinement bonuses from passive calculation)
      this.selectedBuild.includeMindscapeBonuses ?? true,
      false, // includePassiveBonuses = false
      this.selectedBuild.enabledDiscs || {},
      this.selectedBuild.includeSetBonuses ?? true,
      this.selectedBuild.include4pcBonuses ?? true,
    );

    // First pass: calculate all buff values
    const calculatedBuffs = agent.scoring.buffs
      .map((buff) => {
        const isPercent = buff.format === '%';
        let displayValue = buff.value;

        // Calculate conditional bonuses based on stats WITHOUT passive bonuses
        // This matches the behavior in stat-calculator.service.ts where conditions use pre-refinement values
        if (buff.condition && statsWithoutPassives) {
          const sourceStat = this.getStatValueFromStats(statsWithoutPassives, buff.condition.sourceStat);
          const excess = Math.max(0, sourceStat - buff.condition.threshold);
          let calculatedValue = excess * buff.condition.ratio;

          // Apply cap if specified
          if (buff.condition.cap !== undefined) {
            calculatedValue = Math.min(calculatedValue, buff.condition.cap);
          }

          displayValue = String(Math.round(calculatedValue * 10) / 10);
        }

        let displayName: string | undefined;
        switch (buff.type) {
          case 'ATKBonus':
            displayName = 'ATK';
            break;
          case 'HPBonus':
            displayName = 'HP';
            break;
          case 'DEFBonus':
            displayName = 'DEF';
            break;
          case 'CRITRateBonus':
            displayName = 'CRIT Rate';
            break;
          case 'CRITDMGBonus':
            displayName = 'CRIT DMG';
            break;
          case 'PENRatioBonus':
            displayName = 'PEN Ratio';
            break;
          case 'AnomalyProficiencyBonus':
          case 'AnomalyProficiency':
            displayName = 'Anomaly Proficiency';
            break;
          case 'AnomalyMasteryBonus':
          case 'AnomalyMastery':
            displayName = 'Anomaly Mastery';
            break;
          case 'ImpactBonus':
            displayName = 'Impact';
            break;
          case 'EnergyRegenBonus':
            displayName = 'Energy Regen';
            break;
        }

        if (!displayName) {
          return;
        }

        return {
          name: displayName,
          value: parseFloat(displayValue),
          isPercent: isPercent,
        };
      })
      .filter((b): b is { name: string; value: number; isPercent: boolean } => b !== undefined);

    // Second pass: combine buffs with same name and format
    const combined = new Map<string, { name: string; value: number; isPercent: boolean }>();

    for (const buff of calculatedBuffs) {
      const key = `${buff.name}:${buff.isPercent}`;
      const existing = combined.get(key);

      if (existing) {
        existing.value += buff.value;
      } else {
        combined.set(key, { ...buff });
      }
    }

    // Convert back to array and format values as strings
    return Array.from(combined.values()).map((buff) => ({
      name: buff.name,
      value: String(Math.round(buff.value * 10) / 10),
      isPercent: buff.isPercent,
    }));
  }

  private getStatValueFromStats(stats: any, statKey: string): number {
    const statMap: { [key: string]: string } = {
      hp: 'hp',
      atk: 'atk',
      def: 'def',
      impact: 'impact',
      anomalyMastery: 'anomalyMastery',
      critRate: 'critRate',
      critDmg: 'critDmg',
      anomalyProficiency: 'anomalyProficiency',
      pen: 'pen',
      penRatio: 'penRatio',
      energyRegen: 'energyRegen',
    };

    const mappedKey = statMap[statKey];
    return mappedKey ? stats[mappedKey] : 0;
  }

  // Reads stat weights and breakpoints; breakdown plus the total of effective substats
  protected readonly substatBreakdown = computed(() => {
    this.referenceDataReady();
    return this.computeSubstatBreakdown();
  });

  private computeSubstatBreakdown(): {
    breakdown: Array<{
      name: string;
      value: string;
      isPercent: boolean;
      rollCount: number;
      isPriority: boolean;
    }>;
    totalEffectiveSubstats: number;
  } {
    if (!this.selectedBuild || !this.selectedBuild.equippedDiscs) {
      return { breakdown: [], totalEffectiveSubstats: 0 };
    }

    const substatTotals: { [key: string]: number } = {};
    const rollCounts: { [key: string]: number } = {};
    const enabledDiscs = this.selectedBuild.enabledDiscs || {};

    // Resolve priority stats against the build type the user pinned (or that was
    // auto-detected), so effective substats match the stats we highlight. Dual-build
    // agents value different stats per profile - a flat per-agent list cannot.
    const equippedDiscsList = Object.values(this.selectedBuild.equippedDiscs || {}).filter((d) => d);
    const buildWeights = this.scoringService.getBuildStatWeights(
      this.selectedBuild.agentId,
      this.scoringService.resolveBuildType(
        equippedDiscsList,
        this.selectedBuild.agentId,
        this.selectedBuild.preferredBuildType,
      ),
    );

    const agentBreakpoints = this.scoringService.getAgentBreakpoints(this.selectedBuild.agentId);
    // Any stat the build values at all counts as effective, matching how the game
    // and HoYoLAB report effective substats - low-weight stats like flat ATK still
    // contribute. Agents with no weights fall back to the breakpoints list, as
    // isPrioritySubstat() does.
    const priorityStats =
      Object.keys(buildWeights).length > 0
        ? Object.keys(buildWeights).filter((stat) => buildWeights[stat] > 0)
        : agentBreakpoints?.priorityStats || [];

    Object.entries(this.selectedBuild.equippedDiscs).forEach(([slot, disc]) => {
      const isEnabled = enabledDiscs[slot] ?? true;

      if (disc && disc.subStats && isEnabled) {
        disc.subStats.forEach((subStat) => {
          if (!substatTotals[subStat.type]) {
            substatTotals[subStat.type] = 0;
            rollCounts[subStat.type] = 0;
          }
          substatTotals[subStat.type] += subStat.value;
          const rollCount = subStat.rolls || calculateRollCount(subStat.type, subStat.value);
          rollCounts[subStat.type] += rollCount;
        });
      }
    });

    const result = Object.entries(substatTotals).map(([type, value]) => {
      const isPercent = type.includes('%') || ['CRIT_Rate', 'CRIT_DMG', 'HP%', 'ATK%', 'DEF%'].includes(type);

      let displayName: string;
      switch (type) {
        case 'HP':
          displayName = 'Flat HP';
          break;
        case 'HP%':
          displayName = 'HP';
          break;
        case 'ATK':
          displayName = 'Flat ATK';
          break;
        case 'ATK%':
          displayName = 'ATK';
          break;
        case 'DEF':
          displayName = 'Flat DEF';
          break;
        case 'DEF%':
          displayName = 'DEF';
          break;
        case 'CRIT_Rate':
          displayName = 'CRIT Rate';
          break;
        case 'CRIT_DMG':
          displayName = 'CRIT DMG';
          break;
        case 'Anomaly_Proficiency':
          displayName = 'Anomaly Proficiency';
          break;
        case 'Anomaly_Mastery':
          displayName = 'Anomaly Mastery';
          break;
        case 'PEN':
          displayName = 'PEN';
          break;
        case 'Impact':
          displayName = 'Impact';
          break;
        case 'Energy_Regen':
          displayName = 'Energy Regen';
          break;
        default:
          displayName = type;
      }

      // Anything the resolved priority list names is highlighted and counted,
      // flat stats included - the list already reflects what the build values.
      const isPriority = priorityStats.some((priorityStat: string) => {
        const normalizedType = type.replace(/_/g, ' ').toLowerCase();
        const normalizedPriority = priorityStat.replace(/_/g, ' ').toLowerCase();
        return normalizedType === normalizedPriority || displayName.toLowerCase() === normalizedPriority;
      });

      return {
        name: displayName,
        value: value.toFixed(1),
        isPercent: isPercent,
        rollCount: rollCounts[type] || 0,
        isPriority: isPriority,
        originalType: type, // Keep the original type for proper matching in share image
      };
    });

    const percentOrder = ['ATK', 'HP', 'DEF', 'CRIT Rate', 'CRIT DMG'];

    const sortedBreakdown = result.sort((a, b) => {
      if (a.isPercent && !b.isPercent) return -1;
      if (!a.isPercent && b.isPercent) return 1;

      if (a.isPercent && b.isPercent) {
        const aIndex = percentOrder.indexOf(a.name);
        const bIndex = percentOrder.indexOf(b.name);

        if (aIndex !== -1 && bIndex !== -1) {
          return aIndex - bIndex;
        }
        if (aIndex !== -1) return -1;
        if (bIndex !== -1) return 1;
        return a.name.localeCompare(b.name);
      }

      return a.name.localeCompare(b.name);
    });

    // Calculate total effective substats (sum of roll counts for priority stats only)
    const totalEffectiveSubstats = sortedBreakdown
      .filter((stat) => stat.isPriority)
      .reduce((sum, stat) => sum + stat.rollCount, 0);

    return {
      breakdown: sortedBreakdown,
      totalEffectiveSubstats: totalEffectiveSubstats,
    };
  }

  getEquippedDiscsCount(build: AgentBuild): number {
    return Object.keys(build.equippedDiscs).length;
  }

  // Helper to calculate dynamic font size based on name length
  getAgentNameFontSize(name: string): string {
    const baseSize = 0.75; // em
    const minSize = 0.45; // em
    const comfortableLength = 12; // characters before scaling starts

    if (name.length <= comfortableLength) {
      return `${baseSize}em`;
    }

    // Scale down for longer names
    // For every character over comfortableLength, reduce font size by 4%
    const overageChars = name.length - comfortableLength;
    const reductionFactor = 1 - overageChars * 0.04;
    const scaledSize = Math.max(minSize, baseSize * reductionFactor);

    return `${scaledSize}em`;
  }

  // Disc management methods
  openDiscPicker(slot: DiscSlot) {
    if (!this.selectedBuild) return;
    this.selectedDiscSlot = slot;
    this.discPickerReturnTo = null;
    this.pickerReturnFocus = false;
    this.showDiscPicker = true;
    // Update the filtered discs when opening the picker (the disc set list is a computed())
    this.updateFilteredDiscs();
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
    const existingSubStats = equippedDisc.subStats.map((s) => ({
      type: s.type,
      // Widened, not narrowed: the padding rows below hold ''
      value: s.value as string | number, // Keep as number for display
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '' as SubStatType, value: '' });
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

  // The stat calculator's cache is size-limited and keyed on every input; clearing it changes no value. The score
  // and display caches this used to clear are computed() values now (LOGIC-10).
  private clearScoreCaches(): void {
    this.statCalculator.clearCache();
  }

  async unequipDisc(slot: DiscSlot, event: Event) {
    event.stopPropagation();
    if (!this.selectedBuild) return;

    try {
      await this.buildService.unequipDisc(this.selectedBuild.id, slot);
      this.clearScoreCaches();
    } catch (error) {
      console.error('Error unequipping disc:', error);
    }
  }

  protected readonly setBonuses = computed((): string[] => {
    this.referenceDataReady();
    if (!this.selectedBuild) return [];
    return this.statCalculator.getSetBonuses(this.selectedBuild.equippedDiscs);
  });

  protected readonly fourPcEffectBonuses = computed((): string[] => {
    this.referenceDataReady();
    if (!this.selectedBuild) return [];
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    if (!agent) return [];

    return this.statCalculator.get4pcEffectBonuses(
      this.selectedBuild.equippedDiscs,
      agent,
      this.selectedBuild.equippedWEngine || null,
      this.selectedBuild.mindscapeLevel || 0,
      this.selectedBuild.wEngineRefinement || 1,
    );
  });

  // Disc picker methods

  /**
   * The disc sets the picker lists, filtered by the debounced search terms. `discFilterSet` is a plain field that
   * nothing writes (no template binding; CLEAN-11), so it is not a dependency.
   */
  protected readonly filteredDiscSets = computed((): DiscSet[] => {
    // OPTIMIZED: Single-pass filtering instead of 3 separate filter() calls
    const searchLower = this.debouncedDiscSearch().toLowerCase();
    const effectSearchLower = this.debouncedDiscEffectSearch().toLowerCase();

    return this.referenceDiscSets.filter((s) => {
      // Filter by set name (exact match)
      if (this.discFilterSet && s.name !== this.discFilterSet) {
        return false;
      }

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

  /**
   * Updates the cached filtered discs based on current filter criteria
   * Called when filters change
   */
  private updateFilteredDiscs(): void {
    // OPTIMIZED: Single-pass filtering instead of 4 separate filter() calls
    // Pre-compute lowercase search term outside the loop
    const searchLower = this.debouncedDiscSearch().toLowerCase();

    // DiscService's indexes keep this search small
    let sourceDiscs: Disc[];

    // Start with the smallest possible set for maximum performance
    if (this.showOnlyUnequipped) {
      // Use pre-filtered unequipped list (O(1) lookup)
      sourceDiscs = this.discService.getUnequippedDiscs();
    } else if (this.selectedDiscSlot) {
      // Use slot index (O(1) lookup) - reduces from ~500 discs to ~80 discs
      sourceDiscs = this.discService.getDiscsBySlot(this.selectedDiscSlot);
    } else if (this.discFilterSet) {
      // Use set index (O(1) lookup) - reduces from ~500 discs to ~30 discs
      sourceDiscs = this.discService.getDiscsBySet(this.discFilterSet);
    } else {
      // No indexes apply, use full array
      sourceDiscs = this.allDiscs;
    }

    // Single-pass filter on remaining criteria
    this.cachedFilteredDiscs = sourceDiscs.filter((d) => {
      // Filter by selected slot (only if not already pre-filtered by index above)
      if (this.selectedDiscSlot && !this.showOnlyUnequipped && d.slot !== this.selectedDiscSlot) {
        return false;
      }

      // Filter by set (only if not already pre-filtered by index above)
      if (this.discFilterSet && !this.selectedDiscSlot && !this.showOnlyUnequipped && d.set !== this.discFilterSet) {
        return false;
      }

      // Filter by search term
      if (searchLower && !d.set.toLowerCase().includes(searchLower)) {
        return false;
      }

      // Filter unequipped only (only if not already pre-filtered by index above)
      if (this.showOnlyUnequipped && d.equippedBy) {
        return false;
      }

      return true;
    });
  }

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
        // User-provided main stat for slots 4-6
        mainStat = this.compareCustomDisc.mainStat!;
      }

      // Create a new disc from the custom disc data
      const newDisc: Disc = {
        uid: `custom-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        slot: this.compareCustomDisc.slot!,
        set: this.compareCustomDisc.set!,
        rarity: this.compareCustomDisc.rarity || 'S',
        level: this.compareCustomDisc.level || 15,
        mainStat: mainStat,
        subStats: this.compareCustomDisc.subStats!.filter((s) => s.value > 0), // Filter out empty substats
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

      this.clearScoreCaches(); // Invalidate caches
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
  onCompareMainStatTypeChange(mainStatType: string): void {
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
      this.compareCustomDisc = { ...this.compareCustomDisc, mainStat: { type: mainStatType as MainStatType, value } };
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
      const index = parseInt(field.split('-')[1]);
      const subField = field.split('-')[2]; // 'type' or 'value'

      const subStats = [...(disc.subStats || [])];
      while (subStats.length <= index) {
        subStats.push({ type: '' as SubStatType, value: 0 });
      }

      if (subField === 'type') {
        subStats[index] = { ...subStats[index], type: value };
      } else if (subField === 'value') {
        subStats[index] = { ...subStats[index], value: parseDecimalInput(String(value)) || 0 };
      }
      this.compareCustomDisc = { ...disc, subStats };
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
      .filter((t): t is SubStatType => t !== null);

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

    // Check if main stat has a value
    if (!mainStatValue || mainStatValue === 0) {
      return null;
    }

    // Filter out empty substats (those with no value or value === 0)
    const validSubStats = (this.compareCustomDisc.subStats || []).filter((s) => s && s.value && s.value > 0);

    // Need ALL 4 substats filled in before showing a rating
    if (validSubStats.length < 4) {
      return null;
    }

    // Create a temporary full disc object for scoring
    const tempDisc: Disc = {
      uid: 'temp-compare',
      slot: this.compareCustomDisc.slot!,
      set: this.compareCustomDisc.set!,
      rarity: this.compareCustomDisc.rarity || 'S',
      level: this.compareCustomDisc.level || 15,
      mainStat: {
        type: this.compareCustomDisc.mainStat.type,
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
    let mainStatType: MainStatType;
    let mainStatValue: number;

    if (
      this.selectedDiscSlot === 'Drive1' ||
      this.selectedDiscSlot === 'Drive2' ||
      this.selectedDiscSlot === 'Drive3'
    ) {
      // Fixed main stats for slots 1-3
      mainStatType = this.getDefaultMainStatForSlot(this.selectedDiscSlot);
      mainStatValue = this.getMainStatValueForSlot(this.selectedDiscSlot);
    } else {
      // User input for slots 4-6
      mainStatType = this.discFormData.mainStatType as MainStatType;
      // Convert string to number if needed
      mainStatValue =
        typeof this.discFormData.mainStatValue === 'string'
          ? parseFloat(this.discFormData.mainStatValue) || 0
          : this.discFormData.mainStatValue;
    }

    // Validate substats: Impact and Energy_Regen cannot be disc substats
    const invalidSubstats = this.discFormData.subStats.filter((s) => s.type === 'Impact' || s.type === 'Energy_Regen');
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
          subStats: this.discFormData.subStats
            .filter((s) => s.type !== '')
            .map((s) => {
              const value = typeof s.value === 'string' ? parseDecimalInput(s.value) || 0 : s.value;
              return {
                type: s.type as SubStatType,
                value: value,
                rolls: calculateRollCount(s.type, value),
              };
            }),
        };

        // Update in inventory
        await this.discService.updateDisc(this.editingDiscUid, updates);

        // Get the updated disc from inventory
        const updatedDisc = this.discService.getDiscById(this.editingDiscUid);

        if (updatedDisc) {
          // Check if we're editing a disc in loadout creation mode
          if (this.showCreateEmptyForm && this.loadoutCreationSlot) {
            // Update the disc in the new loadout being created
            this.newLoadoutDiscs = { ...this.newLoadoutDiscs, [this.loadoutCreationSlot]: updatedDisc };
            this.loadoutCreationSlot = null; // Clear the slot
          } else {
            // Normal mode: Update the build's equippedDiscs with the updated disc
            const currentDiscs = { ...this.selectedBuild.equippedDiscs };
            currentDiscs[this.selectedDiscSlot] = updatedDisc;
            await this.buildService.updateBuild(this.selectedBuild.id, {
              equippedDiscs: currentDiscs,
            });
          }
        }

        // Disc stats changed, so cached scores are stale
        this.clearScoreCaches();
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
          subStats: this.discFormData.subStats
            .filter((s) => s.type !== '')
            .map((s) => {
              const value = typeof s.value === 'string' ? parseDecimalInput(s.value) || 0 : s.value;
              return {
                type: s.type as SubStatType,
                value: value,
                rolls: calculateRollCount(s.type, value),
              };
            }),
          lock: false,
        };

        // Add disc to inventory
        await this.discService.addDisc(newDisc);

        // Check if we're in loadout creation mode
        if (this.showCreateEmptyForm && this.loadoutCreationSlot) {
          // Add to the new loadout being created instead of equipping to build
          this.newLoadoutDiscs = { ...this.newLoadoutDiscs, [this.loadoutCreationSlot]: newDisc };
          this.loadoutCreationSlot = null; // Clear the slot
        } else {
          // Normal mode: Equip it to the build
          await this.buildService.equipDisc(this.selectedBuild.id, newDisc);
        }

        // New disc, so cached scores are stale
        this.clearScoreCaches();
      }

      this.closeDiscForm();
    } catch (error) {
      console.error('Error creating/updating disc:', error);
      alert(this.isEditMode ? 'Error updating disc' : 'Error creating disc');
    } finally {
      this.isProcessingDiscAction = false;
    }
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

  // Disc scoring methods
  getDiscScore(disc: Disc): ScoredDisc | null {
    if (!this.selectedBuild) return null;

    // Wait for scoring service to load data before calculating
    if (!this.isScoringDataLoaded()) {
      return null;
    }

    // Get active upgrade plan if one is set
    const activePlan = this.activePlan();

    // Detect build type based on ALL equipped discs (not just this one)
    const detectedBuildType = this.discScoreBuildType();

    const result = this.scoringService.calculateDiscScore(
      disc,
      this.selectedBuild.agentId,
      detectedBuildType, // Use detected build type based on all 6 discs
      activePlan, // Pass upgrade plan to override default weights
    );

    return {
      score: result.score,
      rating: result.rating,
      ratingClass: this.getDiscRatingClass(result.rating),
    };
  }

  /** The selected build's active plan, from the plans signal (the same objects `getPlanById()` returns). */
  private readonly activePlan = computed(() => {
    const planId = this.selectedBuild?.activeUpgradePlanId;
    return planId ? this.availablePlans.find((p) => p.id === planId) : undefined;
  });

  /**
   * The plan dropdown's value: the active plan's ID, or undefined for "(Default)", also when the build's link names a
   * plan that is gone, as the ratings already treat it (BUG-30). Computed here because `?.` in a template gives null,
   * which does not match the "(Default)" option's undefined.
   */
  protected readonly activePlanId = computed(() => this.activePlan()?.id);

  /** The build type disc scores use: resolved from ALL equipped discs, undefined while none is equipped. */
  private readonly discScoreBuildType = computed(() => {
    this.referenceDataReady();
    if (!this.selectedBuild) return undefined;
    const allDiscs = Object.values(this.selectedBuild.equippedDiscs || {}).filter((d) => d);
    return allDiscs.length > 0
      ? this.scoringService.resolveBuildType(
          allDiscs,
          this.selectedBuild.agentId,
          this.selectedBuild.preferredBuildType,
        )
      : undefined;
  });

  /** Scores of the selected build's equipped discs, by slot (the build view's badges). */
  protected readonly equippedDiscScores = computed(() => {
    const scores: { [slot: string]: ScoredDisc | null } = {};
    for (const [slot, disc] of Object.entries(this.selectedBuild?.equippedDiscs ?? {})) {
      if (disc) scores[slot] = this.getDiscScore(disc);
    }
    return scores;
  });

  private getDiscRatingClass(rating: DiscRating): string {
    return `rating-${rating.grade.toLowerCase().replace(/\s+/g, '-')}`;
  }

  // Build scoring methods
  protected readonly buildScore = computed((): { score: number; rating: BuildRating; ratingClass: string } | null => {
    if (!this.selectedBuild) return null;

    // Wait for scoring service to load data before calculating
    if (!this.isScoringDataLoaded()) {
      return null;
    }

    // Get equipped discs as array
    const equippedDiscsArray = Object.values(this.selectedBuild.equippedDiscs).filter((d) => d !== undefined);

    // Get agent info for damage estimation
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);

    // Get active upgrade plan if one is set
    const activePlan = this.activePlan();

    // Use composite scoring which accounts for disc quality, W-Engine, Mindscape, set bonuses, and damage estimation
    const result = this.scoringService.calculateCompositeBuildScore(
      this.selectedBuild.agentId,
      this.selectedBuild.calculatedStats,
      equippedDiscsArray,
      this.selectedBuild.equippedWEngine || undefined,
      this.selectedBuild.wEngineRefinement || 1,
      this.selectedBuild.mindscapeLevel || 0,
      agent?.name,
      agent?.specialty,
      agent?.element,
      60, // Default level 60, can be updated later
      // Agent passives (DEF Shred, LacerationBonus, ...) feed damage estimation.
      // Passing them through keeps the rating consistent with the stat panel,
      // which already applies these buffs via StatCalculatorService.
      agent?.scoring,
      undefined, // wengineScoring - W-Engine model carries no scoring data yet
      activePlan, // Pass upgrade plan to override default weights and breakpoints
      this.selectedBuild.preferredBuildType,
    );

    return {
      score: result.score,
      rating: result.rating,
      ratingClass: this.getBuildRatingClass(result.rating),
    };
  });

  private getBuildRatingClass(rating: BuildRating): string {
    return `rating-${rating.grade.toLowerCase().replace(/\s+/g, '-')}`;
  }

  protected readonly buildFeedback = computed((): FeedbackItem[] => {
    if (!this.selectedBuild) return [];

    // Wait for scoring service to load data
    if (!this.isScoringDataLoaded()) {
      return [];
    }

    // Get active upgrade plan if one is set
    const activePlan = this.activePlan();

    return this.scoringService.generateBuildFeedback(
      this.selectedBuild.agentId,
      this.selectedBuild.calculatedStats,
      this.selectedBuild.equippedDiscs,
      !!this.selectedBuild.equippedWEngine,
      this.isWEngineSpecialtyMatch(),
      activePlan,
      this.selectedBuild.preferredBuildType,
      // selectedBuild was checked above; TS drops that narrowing inside the callback
      this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId)?.specialty,
    );
  });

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
      mainStatType = this.discFormData.mainStatType as MainStatType;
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
      .filter((t): t is SubStatType => t !== null);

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
    const editedDisc =
      this.isEditMode && this.editingDiscUid ? this.discService.getDiscById(this.editingDiscUid) : null;
    if (editedDisc && (editedDisc.rarity !== 'S' || editedDisc.level !== 15)) {
      return null;
    }
    return getDiscFormSubstatError(this.discFormData.subStats);
  }

  /**
   * Check if a disc has validation errors (for existing discs)
   */
  hasDiscValidationErrors(disc: Disc): boolean {
    return hasValidationErrors(disc);
  }

  /**
   * Get formatted validation error tooltip for a disc
   */
  getDiscValidationTooltip(disc: Disc): string {
    const errors = getDiscValidationErrors(disc);
    if (errors.length === 0) {
      return '';
    }
    return `Validation errors:\n${errors.map((e) => `• ${e}`).join('\n')}`;
  }

  /** `areBreakpointsLoaded()`, with `referenceDataReady` read first so that whatever calls this re-runs when the data lands. */
  private isScoringDataLoaded(): boolean {
    this.referenceDataReady(); // a dependency only: the result is today's check, unchanged
    return this.scoringService.areBreakpointsLoaded();
  }

  // Check if a substat type is a priority stat for the selected build's agent
  // Now uses build-aware weights that adapt based on detected build type (CRIT vs Anomaly)
  isPrioritySubstat(substatType: SubStatType): boolean {
    const priority = this.prioritySubstatSource();
    if (!priority) {
      return false;
    }

    // Special case: Miyabi (1091) - always treat Anomaly_Proficiency as priority
    if (priority.agentId === '1091' && substatType === 'Anomaly_Proficiency') {
      return true;
    }

    // Check if this substat is valued in the detected build (weight >= 1.0)
    if (Object.keys(priority.buildWeights).length > 0) {
      return (priority.buildWeights[substatType] || 0) >= 1.0;
    }

    // Fallback to priorityStats array if no stat weights available (legacy agents)
    const breakpoints = priority.breakpoints;
    if (breakpoints?.priorityStats && Array.isArray(breakpoints.priorityStats)) {
      return breakpoints.priorityStats.includes(substatType);
    }

    return false;
  }

  /** What isPrioritySubstat() checks against, for the selected build: its build-aware weights and breakpoints. */
  private readonly prioritySubstatSource = computed(() => {
    if (!this.selectedBuild || !this.isScoringDataLoaded()) {
      return null;
    }

    // Get all equipped discs for build detection
    const equippedDiscs: Disc[] = [];
    if (this.selectedBuild.equippedDiscs) {
      Object.values(this.selectedBuild.equippedDiscs).forEach((disc) => {
        if (disc) equippedDiscs.push(disc);
      });
    }

    // Detect build type (CRIT, Anomaly, or Support) based on equipped discs
    const detectedBuildType =
      equippedDiscs.length > 0
        ? this.scoringService.resolveBuildType(
            equippedDiscs,
            this.selectedBuild.agentId,
            this.selectedBuild.preferredBuildType,
          )
        : 'CRIT';

    // Get build-aware stat weights
    const buildWeights = this.scoringService.getBuildStatWeights(this.selectedBuild.agentId, detectedBuildType);

    return {
      agentId: this.selectedBuild.agentId,
      buildWeights,
      breakpoints: this.scoringService.getAgentBreakpoints(this.selectedBuild.agentId),
    };
  });

  // The main stat type, with its value auto-filled for slots 4-6 (cleared otherwise)
  onMainStatTypeChange(mainStatType: string): void {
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
  setDiscFormSubStat(index: number, change: { type?: string; value?: string | number }): void {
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

  // Image preloading methods
  private preloadAgentImages(agents: Agent[]): void {
    if (!agents || agents.length === 0) {
      return; // Don't preload if no agents yet
    }

    // The thumbnails the agent picker and builds list show; the full portrait is fetched by the
    // share image when it is generated (PERF-01).
    // filter drops the missing icons; TS does not narrow on a truthiness filter
    const imageUrls = agents.map((agent) => agent.iconThumb || agent.icon).filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(imageUrls);
  }

  private preloadWEngineImages(wEngines: WEngine[]): void {
    if (!wEngines || wEngines.length === 0) {
      return; // Don't preload if no W-Engines yet
    }

    // Preload static W-Engine icons only
    // MP4 videos are NOT preloaded because:
    // 1. Image preloader doesn't support video formats (causes console warnings)
    // 2. Videos use lazy loading which is more efficient
    // 3. Videos load on-demand when displayed
    // filter drops the missing icons; TS does not narrow on a truthiness filter
    const staticImageUrls = wEngines.map((engine) => engine.icon).filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(staticImageUrls);
  }

  private preloadDiscSetImages(discSets: DiscSet[]): void {
    if (!discSets || discSets.length === 0) {
      return; // Don't preload if no disc sets yet
    }

    // filter drops the missing icons; TS does not narrow on a truthiness filter
    const imageUrls = discSets.map((discSet) => discSet.icon).filter((icon) => icon) as string[];

    this.imagePreloader.preloadImages(imageUrls);
  }

  // Text formatting helpers for consistent UI display
  formatStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    const formatted = statType.replace(/_/g, ' ');

    return formatted;
  }

  // Format W-Engine stat type with normalization (removes trailing %)
  formatWEngineStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    let formatted = statType.replace(/_/g, ' ');

    // Remove trailing % since values already include the % symbol
    formatted = formatted.replace(/%$/, '');

    return formatted;
  }

  formatDiscSlot(slot: DiscSlot): string {
    // Convert "Drive1" to "Drive 1", "Drive2" to "Drive 2", etc.
    return slot.replace(/(\D+)(\d+)/, '$1 $2');
  }

  // Debounced search handlers
  onDiscSearchChange(searchTerm: string) {
    this.discSearchSubject$.next(searchTerm);
  }

  onDiscEffectSearchChange(searchTerm: string) {
    this.discEffectSearchSubject$.next(searchTerm);
  }

  onWEngineSearchChange(searchTerm: string) {
    this.wengineSearchSubject$.next(searchTerm);
  }

  // Confirmation dialog methods
  showConfirmation(
    title: string,
    message: string,
    onConfirm: () => void,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    // Red confirm button for destructive actions; pass false for routine ones
    danger = true,
  ) {
    this.confirmDialogData = {
      title,
      message,
      confirmText,
      cancelText,
      onConfirm,
      danger,
    };
    this.showConfirmDialog = true;
    this.cdr.markForCheck();
  }

  confirmAction() {
    if (this.confirmDialogData.confirmDisabled) return;
    this.confirmDialogData.onConfirm();
    this.closeConfirmDialog();
  }

  closeConfirmDialog() {
    this.showConfirmDialog = false;
    this.enkaPending = null;
    this.enkaBuildChoices = [];
    this.cdr.markForCheck();
  }

  // The tab list follows the WAI-ARIA tabs pattern with manual activation (MOB-17, slice 4.8a step 7): arrow keys,
  // Home and End move focus between the tabs without switching, because a switch renders the whole panel; Enter or
  // Space switches through the button's own click. A key with a modifier is left to the browser (Alt+Left is Back).
  onTabListKeydown(event: KeyboardEvent) {
    if (!(event.currentTarget instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const current = tabs.findIndex((tab) => tab === event.target);
    if (current < 0) return;
    const last = tabs.length - 1;
    const targets: Record<string, number> = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    tabs[next].focus();
  }

  // Escape closes the first open entry of this list, so the order is the priority when several are open
  // (CC-48: replaces an else-if chain; same order). Modals that are native <dialog>s (slice 4.8a step 4: the
  // confirm, Enka import, share, Add Agent, disc picker, disc form and Compare dialogs) close themselves on Esc and
  // are not in it. Loadouts stays a div (its toasts would sit under a native dialog).
  private readonly escapeClosers: readonly (readonly [isOpen: () => boolean, close: () => void])[] = [
    [() => this.showLoadoutsModal, () => this.closeLoadoutsModal()],
    [
      () => this.showWEnginePicker,
      () => {
        this.showWEnginePicker = false;
      },
    ],
  ];

  // Keyboard shortcuts handler. A key pressed inside a native modal <dialog> is left to the browser where the dialog
  // acts on it itself: Esc closes the dialog, and Enter on a focused button, link, select or text area works that
  // control (so Enter on Cancel cancels). Calling preventDefault on such an Esc would keep the dialog open.
  handleKeyboardEvent(event: KeyboardEvent) {
    const fromDialog = event.target instanceof Element && event.target.closest('dialog') !== null;
    // While a native dialog is open the browser's Esc closes that dialog alone, even when focus has fallen to the
    // body; the list must not also close what lies under it (Loadouts, the W-Engine picker). A held Esc's repeats
    // are ignored for the same reason: the first one may have closed a dialog, and the next must not close Loadouts.
    if (event.key === 'Escape' && !event.repeat && !fromDialog && !document.querySelector('dialog[open]')) {
      this.closeTopEntryOnEscape(event);
    }
    // A held key repeats: the first Enter can click a button that opens the disc form, and a repeat must not then
    // save it unseen (slice 4.8a step 5, where the disc set and disc cards became buttons)
    if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      !event.repeat &&
      !(fromDialog && CharacterTabComponent.actsOnEnter(event.target))
    ) {
      this.confirmOnEnter(event);
    }
  }

  private static actsOnEnter(target: EventTarget | null): boolean {
    return target instanceof Element && target.matches('button, a[href], select, textarea, summary');
  }

  private closeTopEntryOnEscape(event: KeyboardEvent) {
    const open = this.escapeClosers.find(([isOpen]) => isOpen());
    if (open) {
      open[1]();
      event.preventDefault();
    }
  }

  // Enter confirms the open modal's main action
  private confirmOnEnter(event: KeyboardEvent) {
    if (this.showConfirmDialog) {
      this.confirmAction();
      event.preventDefault();
    } else if (this.showAddAgentModal && this.selectedAgentForAdd) {
      this.addAgentBuild();
      event.preventDefault();
    } else if (this.showDiscForm) {
      this.createAndEquipDisc();
      event.preventDefault();
    }
  }

  // TrackBy functions for performance optimization
  trackByBuildId(_index: number, build: AgentBuild): string {
    return build.id;
  }

  trackByMindscapeLevel(_index: number, level: number): number {
    return level;
  }

  trackByAgentId(_index: number, agent: Agent): string {
    return agent.id;
  }

  trackByWEngineId(_index: number, wEngine: WEngine): string {
    return wEngine.id;
  }

  trackByDiscSlot(_index: number, slot: DiscSlot): string {
    return slot;
  }

  trackByDiscSetName(_index: number, discSet: DiscSet): string {
    return discSet.name;
  }

  // Index tracking on purpose: a disc's substats, the bonus lists, and the feedback list are rebuilt whole
  // for one build and never reorder, and their items have no stable id (a disc form row's type can be empty
  // or change while it is edited, so keying by type would recreate the row and lose input focus).
  trackBySubStatIndex(index: number, _subStat: unknown): number {
    return index;
  }

  trackByBonusIndex(index: number, _bonus: unknown): number {
    return index;
  }

  /**
   * TrackBy function for loadouts list - prevents unnecessary DOM recreation
   */
  trackByLoadoutId(_index: number, loadout: DiscLoadout): string {
    return loadout.id;
  }

  // Index tracking: see trackBySubStatIndex.
  trackByFeedbackIndex(index: number, _item: FeedbackItem): number {
    return index;
  }

  // Share Build as Image

  /** Cached on first use; a failed import is dropped so the next attempt retries. */
  private canvasShareServicePromise?: Promise<CanvasShareImageService>;

  private loadCanvasShareService(): Promise<CanvasShareImageService> {
    this.canvasShareServicePromise ??= import('../../services/canvas-share-image.service')
      .then((m) => this.injector.get(m.CanvasShareImageService))
      .catch((error: unknown) => {
        this.canvasShareServicePromise = undefined;
        throw error;
      });
    return this.canvasShareServicePromise;
  }

  /** Both Enka services load together: every import flow needs the pair. Same caching as above. */
  private enkaServicesPromise?: Promise<{ api: EnkaApiService; importer: EnkaImportService }>;

  private loadEnkaServices(): Promise<{ api: EnkaApiService; importer: EnkaImportService }> {
    this.enkaServicesPromise ??= Promise.all([
      import('../../services/enka-api.service'),
      import('../../services/enka-import.service'),
    ])
      .then(([apiModule, importModule]) => ({
        api: this.injector.get(apiModule.EnkaApiService),
        importer: this.injector.get(importModule.EnkaImportService),
      }))
      .catch((error: unknown) => {
        this.enkaServicesPromise = undefined;
        throw error;
      });
    return this.enkaServicesPromise;
  }

  async shareAsImage() {
    if (!this.selectedBuild) return;
    this.showShareModal = true;
    // Spinner from the first frame: generation starts only after the timeout below
    this.isGeneratingShareImage = true;

    // Start fetching the shared icons/backgrounds now rather than at app start.
    // No await - generateShareImage() prefetches what it needs anyway, this just
    // gives those requests a head start while the modal renders.
    this.loadCanvasShareService()
      .then((service) => service.warmImageCache())
      .catch((error: unknown) => console.warn('Share image service failed to load:', error));

    // Load agent-specific customizations
    this.loadCustomizations();

    this.cdr.markForCheck();

    // Wait for modal and canvas to be rendered
    this.deferDom(() => this.generateShareImage(), 100);
  }

  closeShareModal() {
    this.showShareModal = false;
    // A generation still running stops quietly at its next await (BUG-29); the next open sets this again
    this.isGeneratingShareImage = false;
    // Don't clear custom images - they persist until user explicitly resets them
    this.cdr.markForCheck();
  }

  private isShareOptionUpdating = false;

  onShareOptionChange() {
    if (this.isShareOptionUpdating) return;
    this.isShareOptionUpdating = true;

    // Show loading state immediately
    this.isGeneratingShareImage = true;
    this.cdr.markForCheck();

    // Add a small delay to allow the change detection cycle to complete
    this.deferDom(() => {
      this.generateShareImage();
      this.deferDom(() => (this.isShareOptionUpdating = false), 100);
    }, 50);
  }

  isGeneratingShareImage = false;
  showBuildRating = true;
  showDiscRatings = true;
  customAgentImageUrl: string | null = null;
  customBackgroundImageUrl: string | null = null;
  customBarImageUrl: string | null = null;
  agentImageArtist: string = '';
  backgroundImageArtist: string = '';
  barImageArtist: string = '';
  accentColor: string = '#f4b942'; // Default gold
  customizationOptionsExpanded = window.innerWidth > 768; // Collapsed on mobile by default
  hexInputValue: string = '#f4b942'; // Separate value for hex input to prevent loops

  presetColors = [
    { name: 'Gold', color: '#f4b942' },
    { name: 'Red', color: '#ff4444' },
    { name: 'Blue', color: '#4d96ff' },
    { name: 'Purple', color: '#9c00de' },
    { name: 'Green', color: '#6bcf7f' },
    { name: 'Orange', color: '#ff8c42' },
    { name: 'Cyan', color: '#00d9ff' },
    { name: 'White', color: '#ffffff' },
  ];

  async generateShareImage() {
    // BUG-28: every exit resets the spinner flag, except the BUG-29 quiet stops below
    // The canvas this run draws into. The modal can close, or close and reopen with a new canvas, during an await.
    const displayCanvas = this.shareCanvasRef()?.nativeElement;
    if (!this.selectedBuild || !displayCanvas) {
      this.isGeneratingShareImage = false;
      this.cdr.markForCheck();
      return;
    }

    this.isGeneratingShareImage = true;
    this.cdr.markForCheck(); // Force change detection

    try {
      // Get agent data
      // selectedBuild was checked above; TS drops that narrowing inside the callback
      const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
      if (!agent) {
        console.error('Agent not found');
        alert('Error: Agent data not found');
        this.isGeneratingShareImage = false;
        this.cdr.markForCheck();
        return;
      }

      const shareData = this.buildShareImageData(this.selectedBuild, agent);

      // Generate image using Canvas service
      const canvasShareImageService = await this.loadCanvasShareService();
      if (this.isShareCanvasGone(displayCanvas)) return;
      const rendered = await canvasShareImageService.generateShareImage(shareData);
      if (this.isShareCanvasGone(displayCanvas)) return;

      // PERF-09: copy the rendered canvas straight onto the display canvas (no PNG encode and decode);
      // downloadShareImage() encodes from the display canvas
      displayCanvas.width = rendered.width;
      displayCanvas.height = rendered.height;
      const ctx = displayCanvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(rendered, 0, 0);
      }
      this.isGeneratingShareImage = false;
      this.cdr.markForCheck();
    } catch (error) {
      if (this.isShareCanvasGone(displayCanvas)) return;
      console.error('Error generating share image:', error);
      alert('Error generating share image. Check console for details.');
      this.isGeneratingShareImage = false;
      this.cdr.markForCheck();
    }
  }

  /** The renderer input for a build, read from the component state the build view already shows. */
  private buildShareImageData(build: AgentBuild, agent: Agent): ShareImageData {
    // Collect disc scores
    const discScores = new Map<string, { score: number; rating: any }>();
    Object.values(build.equippedDiscs).forEach((disc) => {
      if (disc) {
        const score = this.getDiscScore(disc);
        if (score) {
          discScores.set(disc.uid, score);
        }
      }
    });

    // Get priority stats for highlighting (stats with weight >= 1.0)
    // Use the same logic as isPrioritySubstat() to ensure consistency

    // Detect build type from equipped discs
    const equippedDiscsList: Disc[] = [];
    Object.values(build.equippedDiscs).forEach((disc) => {
      if (disc) equippedDiscsList.push(disc);
    });

    const detectedBuildType =
      equippedDiscsList.length > 0
        ? this.scoringService.resolveBuildType(equippedDiscsList, build.agentId, build.preferredBuildType)
        : 'CRIT';

    const buildWeights = this.scoringService.getBuildStatWeights(build.agentId, detectedBuildType);

    // Build list of priority stats (weight >= 1.0)
    const priorityStats = Object.keys(buildWeights).filter((stat) => buildWeights[stat] >= 1.0);

    // Special case: Miyabi (1091) - always include Anomaly_Proficiency as priority
    if (build.agentId === '1091' && !priorityStats.includes('Anomaly_Proficiency')) {
      priorityStats.push('Anomaly_Proficiency');
    }

    // Prepare data for Canvas renderer
    return {
      build: build,
      agent: agent,
      buildScore: this.buildScore(),
      discScores: discScores,
      mainStats: this.getMainStats(),
      wEngineStats: this.getWEngineStats(),
      discSets: this.referenceDiscSets,
      substatBreakdown: this.substatBreakdown().breakdown,
      priorityStats: priorityStats,
      totalEffectiveSubstats: this.substatBreakdown().totalEffectiveSubstats,
      showBuildRating: this.showBuildRating && !this.inGameStatsMode,
      showDiscRatings: this.showDiscRatings,
      customAgentImageUrl: this.customAgentImageUrl || undefined,
      customBackgroundImageUrl: this.customBackgroundImageUrl || undefined,
      customBarImageUrl: this.customBarImageUrl || undefined,
      agentImageArtist: this.agentImageArtist || undefined,
      backgroundImageArtist: this.backgroundImageArtist || undefined,
      barImageArtist: this.barImageArtist || undefined,
      accentColor: this.accentColor,
    };
  }

  /**
   * BUG-29: true once the modal this run drew for has closed (closeShareModal() already reset the flag)
   * or was reopened with a new canvas (whose own run owns the flag), so the run stops without an alert.
   */
  private isShareCanvasGone(canvas: HTMLCanvasElement): boolean {
    return this.shareCanvasRef()?.nativeElement !== canvas;
  }

  downloadShareImage() {
    const canvas = this.shareCanvasRef()?.nativeElement;
    if (!this.selectedBuild || !canvas) return;

    // selectedBuild was checked above; TS drops that narrowing inside the callback (this find runs before toBlob)
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);

    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-') // remove illegal filename chars
      .replace('T', '_')
      .slice(0, 19); // YYYY-MM-DD_HH-mm-ss

    canvas.toBlob((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = `${agent?.name || 'build'}-${this.selectedBuild!.name}-${timestamp}.png`;
        link.href = url;
        link.click();
        URL.revokeObjectURL(url);
      }
    });
  }

  // Helper method to compress/resize images before storing
  private async compressImage(file: File, maxWidth: number, maxHeight: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = (e: ProgressEvent<FileReader>) => {
        const img = new Image();

        img.onload = () => {
          // Calculate new dimensions while maintaining aspect ratio
          let width = img.width;
          let height = img.height;

          if (width > maxWidth || height > maxHeight) {
            const aspectRatio = width / height;

            if (width > height) {
              width = maxWidth;
              height = width / aspectRatio;
            } else {
              height = maxHeight;
              width = height * aspectRatio;
            }
          }

          // Create canvas and draw resized image
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');

          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);

            // Convert to PNG (lossless)
            const compressedDataUrl = canvas.toDataURL('image/png');
            resolve(compressedDataUrl);
          } else {
            reject(new Error('Failed to get canvas context'));
          }
        };

        img.onerror = () => reject(new Error('Failed to load image'));
        // readAsDataURL below always produces a string result
        img.src = e.target?.result as string;
      };

      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(file);
    });
  }

  // Custom image upload handlers
  async onCustomAgentImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 800x1200 (portrait orientation for character)
        const compressedImage = await this.compressImage(file, 800, 1200);
        this.customAgentImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress agent image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  async onCustomBackgroundImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 1920x1080 (landscape for background)
        const compressedImage = await this.compressImage(file, 1920, 1080);
        this.customBackgroundImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress background image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  async onCustomBarImageSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];

      try {
        // Compress to max 1000x1500 (portrait for diagonal bar)
        const compressedImage = await this.compressImage(file, 1000, 1500);
        this.customBarImageUrl = compressedImage;
        this.saveCustomizations(); // Persist to localStorage
        this.onShareOptionChange();
      } catch (error) {
        console.error('Failed to compress bar image:', error);
        alert('Failed to process image. Please try a different file.');
      }
    }
  }

  clearCustomAgentImage() {
    this.customAgentImageUrl = null;
    this.agentImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  clearCustomBackgroundImage() {
    this.customBackgroundImageUrl = null;
    this.backgroundImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  clearCustomBarImage() {
    this.customBarImageUrl = null;
    this.barImageArtist = '';
    this.saveCustomizations(); // Update IndexedDB
    // Regenerate the image without the custom image
    this.onShareOptionChange();
  }

  private isColorUpdating = false;

  // Accent color selection methods
  selectAccentColor(color: string) {
    if (this.isColorUpdating) return;
    this.isColorUpdating = true;

    this.accentColor = color;
    this.hexInputValue = color; // Sync hex input
    this.saveCustomizations();
    this.onShareOptionChange(); // Regenerate preview

    this.deferDom(() => (this.isColorUpdating = false), 100);
  }

  onCustomColorSelected() {
    if (this.isColorUpdating) return;
    this.isColorUpdating = true;

    this.hexInputValue = this.accentColor; // Sync hex input
    this.saveCustomizations();
    this.onShareOptionChange(); // Regenerate preview

    this.deferDom(() => (this.isColorUpdating = false), 100);
  }

  isCustomColor(): boolean {
    // The presets are lower case; a typed hex is stored in upper case, so compare without regard to case
    const accent = this.accentColor.toLowerCase();
    return !this.presetColors.some((p) => p.color === accent);
  }

  onHexInputChange(value: string) {
    if (!value || this.isColorUpdating) return;

    let formattedValue = value.trim();

    // Auto-add # if user doesn't include it
    if (formattedValue && !formattedValue.startsWith('#')) {
      formattedValue = '#' + formattedValue;
      this.hexInputValue = formattedValue;
    }

    // Convert to uppercase for consistency
    formattedValue = formattedValue.toUpperCase();
    if (formattedValue !== value) {
      this.hexInputValue = formattedValue;
    }

    // Only update accent color if it's a valid hex format
    if (this.isValidHexFormat(formattedValue)) {
      this.accentColor = formattedValue;

      // Only save and regenerate if it's a complete hex color
      if (this.isCompleteHex(formattedValue)) {
        this.isColorUpdating = true;
        this.saveCustomizations();
        this.onShareOptionChange();
        this.deferDom(() => (this.isColorUpdating = false), 100);
      }
    }
  }

  validateHexInput() {
    // On blur, ensure we have a valid complete hex color
    if (!this.isCompleteHex(this.accentColor)) {
      // Reset to default if invalid, in the hex field too
      this.accentColor = '#f4b942';
      this.hexInputValue = '#f4b942';
      this.saveCustomizations();
      this.onShareOptionChange();
    }
  }

  private isValidHexFormat(hex: string): boolean {
    // Allow partial hex input (e.g., #f, #ff, #fff)
    return /^#[0-9A-Fa-f]{0,6}$/.test(hex);
  }

  private isCompleteHex(hex: string): boolean {
    // Check if it's a complete 6-digit hex color
    return /^#[0-9A-Fa-f]{6}$/.test(hex);
  }

  hasAnyCustomizations(): boolean {
    return (
      this.customAgentImageUrl !== null ||
      this.customBackgroundImageUrl !== null ||
      this.customBarImageUrl !== null ||
      this.accentColor.toLowerCase() !== '#f4b942'
    );
  }

  async resetAllCustomizations() {
    if (!this.selectedBuild) return;

    try {
      // Delete from IndexedDB
      await this.buildService['db'].deleteShareCustomization(this.selectedBuild.agentId);

      // Reset local state
      this.customAgentImageUrl = null;
      this.customBackgroundImageUrl = null;
      this.customBarImageUrl = null;
      this.agentImageArtist = '';
      this.backgroundImageArtist = '';
      this.barImageArtist = '';
      this.accentColor = '#f4b942'; // Reset to default gold (lower case, as the Gold preset and the default compare it)
      this.hexInputValue = '#f4b942'; // Sync hex input

      // Regenerate the image with defaults
      this.onShareOptionChange();
    } catch (error) {
      console.error('Failed to reset customizations:', error);
    }
  }

  toggleCustomizationOptions() {
    this.customizationOptionsExpanded = !this.customizationOptionsExpanded;
  }

  // Check IndexedDB storage quota and warn if approaching limit
  private async checkStorageQuota(): Promise<void> {
    try {
      if ('storage' in navigator && 'estimate' in navigator.storage) {
        const estimate = await navigator.storage.estimate();
        const usage = estimate.usage || 0;
        const quota = estimate.quota || 0;

        if (quota > 0) {
          const usageInMB = usage / (1024 * 1024);
          const quotaInMB = quota / (1024 * 1024);
          const percentUsed = (usage / quota) * 100;

          // Warn if over 80% capacity
          if (percentUsed > 80) {
            alert(
              `Warning: You're approaching the browser storage limit!\n\n` +
                `Used: ${usageInMB.toFixed(1)}MB / ${quotaInMB.toFixed(1)}MB (${percentUsed.toFixed(1)}%)\n\n` +
                `Consider clearing some customizations for agents you don't use to free up space.`,
            );
          }
        }
      }
    } catch (error) {
      console.error('Failed to check storage quota:', error);
      // Don't block on error - storage API might not be available
    }
  }

  onArtistCreditChange() {
    // Prevent triggering during image generation to avoid loops
    if (this.isGeneratingShareImage) return;

    this.saveCustomizations();
    this.artistCreditChange$.next();
  }

  async saveCustomizations() {
    if (!this.selectedBuild) return;

    try {
      const agentId = this.selectedBuild.agentId;

      await this.buildService['db'].saveShareCustomization({
        agentId,
        customAgentImage: this.customAgentImageUrl || undefined,
        customBackgroundImage: this.customBackgroundImageUrl || undefined,
        customBarImage: this.customBarImageUrl || undefined,
        agentImageArtist: this.agentImageArtist || undefined,
        backgroundImageArtist: this.backgroundImageArtist || undefined,
        barImageArtist: this.barImageArtist || undefined,
        accentColor: this.accentColor,
      });

      // Check storage quota after saving
      await this.checkStorageQuota();
    } catch (error) {
      console.error('Failed to save customizations to IndexedDB:', error);

      // Check if it's a quota error
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        alert(
          'Storage limit exceeded! Your customizations could not be saved.\n\n' +
            'Please clear some existing customizations for other agents to free up space.',
        );
      } else {
        alert('Failed to save customizations. Please try again or contact support if the issue persists.');
      }
    }
  }

  private async loadCustomizations() {
    if (!this.selectedBuild) return;

    try {
      const agentId = this.selectedBuild.agentId;
      const customization = await this.buildService['db'].getShareCustomization(agentId);

      if (customization) {
        this.customAgentImageUrl = customization.customAgentImage || null;
        this.customBackgroundImageUrl = customization.customBackgroundImage || null;
        this.customBarImageUrl = customization.customBarImage || null;
        this.agentImageArtist = customization.agentImageArtist || '';
        this.backgroundImageArtist = customization.backgroundImageArtist || '';
        this.barImageArtist = customization.barImageArtist || '';
        this.accentColor = customization.accentColor || '#f4b942';
      } else {
        // No customization found, use defaults
        this.customAgentImageUrl = null;
        this.customBackgroundImageUrl = null;
        this.customBarImageUrl = null;
        this.agentImageArtist = '';
        this.backgroundImageArtist = '';
        this.barImageArtist = '';
        this.accentColor = '#f4b942';
      }

      this.hexInputValue = this.accentColor; // Sync hex input
    } catch (error) {
      console.error('Failed to load customizations from IndexedDB:', error);
      // Fall back to defaults on error
      this.customAgentImageUrl = null;
      this.customBackgroundImageUrl = null;
      this.customBarImageUrl = null;
      this.accentColor = '#f4b942';
      this.hexInputValue = this.accentColor;
    }
  }

  // Enka Network UID Import

  loadUidHistory() {
    try {
      const stored = localStorage.getItem(this.UID_HISTORY_KEY);
      if (stored) {
        this.uidHistory = JSON.parse(stored);
      }
    } catch (error) {
      console.error('Failed to load UID history:', error);
      this.uidHistory = [];
    }
  }

  saveUidHistory() {
    try {
      localStorage.setItem(this.UID_HISTORY_KEY, JSON.stringify(this.uidHistory));
    } catch (error) {
      console.error('Failed to save UID history:', error);
    }
  }

  addToUidHistory(uid: string, username: string) {
    const trimmedUid = uid.trim();
    if (!trimmedUid) return;

    // Remove if already exists (to move to front)
    this.uidHistory = this.uidHistory.filter((u) => u.uid !== trimmedUid);

    // Add to front
    this.uidHistory.unshift({ uid: trimmedUid, username });

    // Keep only last MAX_UID_HISTORY items
    if (this.uidHistory.length > this.MAX_UID_HISTORY) {
      this.uidHistory = this.uidHistory.slice(0, this.MAX_UID_HISTORY);
    }

    this.saveUidHistory();
  }

  /**
   * Reload builds after a UID import has saved them. Returns false if they
   * could not be read back, so the caller can say "saved but not shown"
   * instead of reporting a failed save.
   */
  private async reloadBuildsAfterImport(): Promise<boolean> {
    try {
      return await this.buildService.loadBuilds();
    } catch (error) {
      console.error('Builds were imported but could not be reloaded:', error);
      return false;
    }
  }

  async selectUidFromHistory(historyItem: { uid: string; username: string }) {
    this.showUidHistoryDropdown = false;

    // Use global loading overlay for better UX. Released exactly once, by whichever path gets there first, since the
    // overlay counts its holders (BUG-24).
    this.loadingService.show();
    let overlayHeld = true;
    const releaseOverlay = (): void => {
      if (overlayHeld) this.loadingService.hide();
      overlayHeld = false;
    };

    try {
      const enka = await this.loadEnkaServices();
      const uid = historyItem.uid.trim();

      // Fetch data from Enka API
      const enkaResult = await firstValueFrom(enka.api.fetchPlayerData(uid));

      if (!enkaResult) {
        throw new UidImportError(UID_IMPORT_MESSAGES.unreadable);
      }

      // Compare with existing builds
      const comparison = await enka.importer.compareBuilds(enkaResult.builds);

      releaseOverlay();

      // Show confirmation dialog if there are changes
      if (comparison.newBuilds.length > 0 || comparison.updatedBuilds.length > 0) {
        const summary = this.buildImportSummaryMessage(enka.importer, comparison, enkaResult);

        await this.handleUnknownAgents(enkaResult);

        const pending = this.prepareEnkaBuildChoices(enka.importer, enkaResult, uid, comparison);
        const confirm = this.buildImportConfirmation(uid, enkaResult, summary, comparison);
        this.showConfirmation(
          confirm.title,
          confirm.message,
          async () => {
            this.loadingService.show();
            try {
              const result = await enka.importer.importBuilds(pending.comparison);
              this.setOwningUid(uid);

              // Reload builds to show the imported data. Checked on its own:
              // the builds are already saved, so a failure here must not be
              // reported as a failed save.
              if (!(await this.reloadBuildsAfterImport())) {
                this.showInfo('Builds imported', UID_IMPORT_MESSAGES.savedButNotShown);
                return;
              }
              this.warnAboutAffectedLoadouts(result.affectedLoadouts);
            } catch (error) {
              console.error('Import error:', error);
              this.showInfo('Import failed', describeUidImportError(error, 'save'));
            } finally {
              this.loadingService.hide();
            }
          },
          confirm.confirmText,
          'Cancel',
          confirm.danger,
        );
      } else {
        await this.handleUnknownAgents(enkaResult);
        this.showInfo('Nothing to import', this.buildNoChangesMessage(enkaResult));
      }
    } catch (error) {
      releaseOverlay();
      console.error('Enka API error:', error);
      this.showInfo('Import failed', describeUidImportError(error, 'fetch'));
    }
  }

  /**
   * The import confirmation. When builds imported from another UID would be overwritten, it carries
   * the warning (title, text, and button chosen by the user, 2026-11-12); otherwise the plain
   * confirmation. Asked only when an existing build would actually change.
   */
  private buildImportConfirmation(
    uid: string,
    enkaResult: EnkaImportResult,
    summary: string,
    comparison: ImportComparison,
  ): { title: string; message: string; confirmText: string; danger: boolean } {
    const owningUid = this.getOwningUid();
    if (owningUid && owningUid !== uid && comparison.updatedBuilds.length > 0) {
      return {
        title: 'Import from a different UID?',
        message:
          `Your saved builds came from UID ${owningUid}, but you are importing UID ${uid} (${enkaResult.playerName}).\n\n` +
          'Any agent you both have will be overwritten with their levels, mindscapes, W-Engines and discs. ' +
          'Your own data for those agents cannot be recovered.\n\n' +
          `${summary}\n\nContinue?`,
        confirmText: 'Overwrite my builds',
        danger: true,
      };
    }
    return {
      title: 'Import from UID',
      message: `Found player: ${enkaResult.playerName}

          ${summary}

          Do you want to import these builds?`,
      confirmText: 'Import',
      // Importing from your own UID (or the first import) is routine: no red button (7.1.21)
      danger: false,
    };
  }

  /**
   * BUG-09 (Q8): an agent with several builds gets a choice of the build the import updates, defaulting to the most
   * recently edited one; offered only for agents the default comparison would update. Returns the pending import,
   * whose comparison a later choice replaces; the confirmation reads it when the user confirms.
   */
  private prepareEnkaBuildChoices(
    importer: EnkaImportService,
    enkaResult: EnkaImportResult,
    uid: string,
    comparison: ImportComparison,
  ): PendingEnkaImport {
    const updatedIds = new Set(comparison.updatedBuilds.map(({ old }) => old.id));
    this.enkaBuildChoices = comparison.buildChoices
      .filter((choice) => updatedIds.has(choice.targetId))
      .map((choice) => ({
        agentId: choice.agentId,
        agentName: choice.builds[0].name,
        selectedId: choice.targetId,
        options: choice.builds.map((build) => ({ id: build.id, label: this.buildChoiceLabel(build) })),
      }));
    this.enkaPending = { importer, enkaResult, uid, comparison };
    return this.enkaPending;
  }

  /**
   * "Build 2: M2, Hailstorm Shrine, edited 12/20/2026": the build's place in the list, the date in the browser's format;
   * the date part is left out when the stored date cannot be read
   */
  private buildChoiceLabel(build: AgentBuild): string {
    const position = this.builds.findIndex((b) => b.id === build.id) + 1;
    const wEngine = build.equippedWEngine?.name ?? 'no W-Engine';
    const edited = new Date(build.updatedAt);
    const date = Number.isNaN(edited.getTime()) ? '' : `, edited ${edited.toLocaleDateString()}`;
    return `Build ${position}: M${build.mindscapeLevel}, ${wEngine}${date}`;
  }

  /** A build choice changed: compare again against the chosen builds and refresh the confirmation's text */
  async onEnkaBuildChoice(agentId: string, buildId: string): Promise<void> {
    const pending = this.enkaPending;
    if (!pending) return;
    this.enkaBuildChoices = this.enkaBuildChoices.map((choice) =>
      choice.agentId === agentId ? { ...choice, selectedId: buildId } : choice,
    );
    const targets = new Map(this.enkaBuildChoices.map((choice) => [choice.agentId, choice.selectedId]));
    const comparison = await pending.importer.compareBuilds(pending.enkaResult.builds, targets);
    if (this.enkaPending !== pending) return; // the dialog closed meanwhile
    pending.comparison = comparison;
    const summary = this.buildImportSummaryMessage(pending.importer, comparison, pending.enkaResult);
    const { title, message, confirmText, danger } = this.buildImportConfirmation(
      pending.uid,
      pending.enkaResult,
      summary,
      comparison,
    );
    // A choice can leave nothing to import; confirming would then only record the UID as the owner
    const confirmDisabled = comparison.newBuilds.length === 0 && comparison.updatedBuilds.length === 0;
    this.confirmDialogData = { ...this.confirmDialogData, title, message, confirmText, danger, confirmDisabled };
    this.cdr.markForCheck();
  }

  /** The UID of the last completed import on this device, or null (none yet, or storage unavailable). */
  private getOwningUid(): string | null {
    try {
      return localStorage.getItem(OWNING_UID_STORAGE_KEY);
    } catch {
      return null; // storage blocked (private mode): no warning, imports still work
    }
  }

  private setOwningUid(uid: string): void {
    try {
      localStorage.setItem(OWNING_UID_STORAGE_KEY, uid);
    } catch {
      // storage blocked or full: the warning just does not fire later
    }
  }

  /** Shows an acknowledgement-only message in the info dialog (replaces alert(), COPY-Q17). */
  showInfo(title: string, message: string): void {
    this.infoDialog = { title, message };
    this.cdr.markForCheck();
  }

  closeInfoDialog(): void {
    this.infoDialog = null;
    this.cdr.markForCheck();
  }

  /** Loadouts keep pointing at discs an Enka re-import replaced; applying them skips those slots. */
  private warnAboutAffectedLoadouts(count: number): void {
    if (count > 0) {
      this.notificationService.warning(
        `${count} loadout(s) used discs that this import replaced. Those slots are skipped when the loadout is applied.`,
        8000,
      );
    }
  }

  /**
   * Build the message shown when an import produced no importable changes.
   *
   * "All builds are already up to date" is only true when we actually recognized
   * every agent on the profile. If agents were dropped because they're missing
   * from local game data, saying "up to date" hides the real problem - the user
   * sees brand new agents in game and no explanation for why they never import.
   */
  private buildNoChangesMessage(enkaResult: EnkaImportResult): string {
    // An empty showcase is the most common reason an import finds nothing. The
    // profile loads fine, so this is not an error - the agents simply were not
    // published in game. Saying "up to date" here sends the user looking for a
    // bug in the app instead of at their in-game showcase settings.
    if (enkaResult.showcaseCount === 0) {
      return (
        'No agents found in your in-game Character Showcase, so there was ' +
        'nothing to import. In ZZZ, open your profile, add the agents you ' +
        'want to import to your showcase, and make sure "Show Character ' +
        'Details" is enabled. Then wait a few minutes and try again.'
      );
    }

    const skipped = enkaResult.unknownAgentIds.length;

    if (skipped === 0) {
      // Only showcased agents are in an Enka response, so name them: a bare "all up to date" reads
      // as though agents left out of the showcase were checked too.
      const names = enkaResult.builds
        .map((build) => this.referenceAgents.find((a) => a.id === build.agentId)?.name)
        .filter((name): name is string => !!name)
        .sort();
      const who = names.length > 0 ? `Your showcased agents (${names.join(', ')})` : 'Your showcased agents';
      return (
        `${who} are already up to date. Only agents in your in-game Character Showcase can be imported; ` +
        "other agents weren't changed."
      );
    }

    return `No builds were imported. ${this.buildSkippedAgentNotice(skipped)}`;
  }

  /**
   * Shared wording for agents dropped because local game data is out of date.
   * Used both when nothing imported and when only some agents imported.
   */
  private buildSkippedAgentNotice(skipped: number): string {
    const agentWord = skipped === 1 ? 'agent' : 'agents';
    const verb = skipped === 1 ? 'was' : 'were';

    return (
      `${skipped} ${agentWord} on this profile ${verb} skipped because your ` +
      `game data is out of date. Reload the page to update it, then import again.`
    );
  }

  /**
   * Import summary plus a warning about any agents that were skipped, so a
   * partial import doesn't look like a complete one.
   */
  private buildImportSummaryMessage(
    importer: EnkaImportService,
    comparison: ImportComparison,
    enkaResult: EnkaImportResult,
  ): string {
    // The importer is passed in because it is lazily loaded and every caller already holds it.
    const summary = importer.generateImportSummary(comparison);
    const skipped = enkaResult.unknownAgentIds.length;

    if (skipped === 0) {
      return summary;
    }

    return `${summary}\n\nNote: ${this.buildSkippedAgentNotice(skipped)}`;
  }

  /**
   * Flag reference data as stale so the next startup re-seeds it from assets.
   * Recovers users whose local agent list predates a newly released agent.
   */
  private async handleUnknownAgents(enkaResult: EnkaImportResult): Promise<void> {
    if (enkaResult.unknownAgentIds.length === 0) {
      return;
    }

    console.warn(
      `Enka import skipped ${enkaResult.unknownAgentIds.length} unknown agent(s):`,
      enkaResult.unknownAgentIds,
    );

    try {
      await this.dbService.invalidateReferenceData();
    } catch (error) {
      console.error('Failed to invalidate reference data:', error);
    }
  }

  toggleUidHistoryDropdown() {
    this.showUidHistoryDropdown = !this.showUidHistoryDropdown;
    this.cdr.markForCheck();
  }

  clearUidHistory() {
    this.uidHistory = [];
    this.saveUidHistory();
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  openEnkaImportModal() {
    this.cancelEnkaAutoClose();
    this.showEnkaImportModal = true;
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.enkaUid = '';
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  closeEnkaImportModal() {
    this.cancelEnkaAutoClose();
    this.showEnkaImportModal = false;
    this.enkaUid = '';
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.showUidHistoryDropdown = false;
    this.cdr.markForCheck();
  }

  private cancelEnkaAutoClose(): void {
    if (this.enkaAutoClose === undefined) return;
    clearTimeout(this.enkaAutoClose);
    this.pendingDomTimeouts.delete(this.enkaAutoClose);
    this.enkaAutoClose = undefined;
  }

  async importFromEnka() {
    if (!this.enkaUid.trim()) {
      this.enkaImportError = UID_IMPORT_MESSAGES.badUid;
      this.cdr.markForCheck();
      return;
    }

    // A new import replaces any "nothing changed" message, so its auto-close must not fire over the new result
    this.cancelEnkaAutoClose();
    this.isImportingFromEnka = true;
    this.enkaImportError = '';
    this.enkaImportSuccess = '';
    this.cdr.markForCheck();

    try {
      const enka = await this.loadEnkaServices();
      // Captured now: closeEnkaImportModal() clears this.enkaUid before the confirmation runs.
      const uid = this.enkaUid.trim();

      // Fetch data from Enka API
      const enkaResult = await firstValueFrom(enka.api.fetchPlayerData(uid));

      if (!enkaResult) {
        throw new UidImportError(UID_IMPORT_MESSAGES.unreadable);
      }

      // Add UID to history on successful fetch
      this.addToUidHistory(uid, enkaResult.playerName);

      // Compare with existing builds
      const comparison = await enka.importer.compareBuilds(enkaResult.builds);

      // Show confirmation dialog if there are changes
      if (comparison.newBuilds.length > 0 || comparison.updatedBuilds.length > 0) {
        const summary = this.buildImportSummaryMessage(enka.importer, comparison, enkaResult);

        await this.handleUnknownAgents(enkaResult);

        // Close the Enka import modal before showing confirmation dialog
        this.closeEnkaImportModal();

        const pending = this.prepareEnkaBuildChoices(enka.importer, enkaResult, uid, comparison);
        const confirm = this.buildImportConfirmation(uid, enkaResult, summary, comparison);
        this.showConfirmation(
          confirm.title,
          confirm.message,
          async () => {
            try {
              const result = await enka.importer.importBuilds(pending.comparison);
              this.setOwningUid(uid);

              // Reload builds to show the imported data. Checked on its own:
              // the builds are already saved, so a failure here must not be
              // reported as a failed save.
              if (!(await this.reloadBuildsAfterImport())) {
                this.showInfo('Builds imported', UID_IMPORT_MESSAGES.savedButNotShown);
                return;
              }
              this.warnAboutAffectedLoadouts(result.affectedLoadouts);
            } catch (error) {
              console.error('Import error:', error);
              // Re-open the Enka modal to show the error. Opening it clears the error, so set the error after.
              this.openEnkaImportModal();
              this.enkaImportError = describeUidImportError(error, 'save');
            }
          },
          confirm.confirmText,
          'Cancel',
          confirm.danger,
        );
      } else {
        await this.handleUnknownAgents(enkaResult);

        // An empty showcase or stale game data are both problems the user needs
        // to act on, so surface them as errors and leave the modal open rather
        // than auto-dismissing. Only a genuine "nothing changed" is a success.
        if (enkaResult.showcaseCount === 0 || enkaResult.unknownAgentIds.length > 0) {
          this.enkaImportError = this.buildNoChangesMessage(enkaResult);
          this.cdr.markForCheck();
        } else {
          this.enkaImportSuccess = this.buildNoChangesMessage(enkaResult);
          this.cdr.markForCheck();

          // Close once the message has had time to be read aloud (it was 2 s, which cut screen readers short)
          this.enkaAutoClose = this.deferDom(() => this.closeEnkaImportModal(), readingTimeMs(this.enkaImportSuccess));
        }
      }
    } catch (error) {
      console.error('Enka API error:', error);
      this.enkaImportError = describeUidImportError(error, 'fetch');
      this.cdr.markForCheck();
    } finally {
      this.isImportingFromEnka = false;
      this.cdr.markForCheck();
    }
  }

  // Upgrade plan methods

  /**
   * Get all upgrade plans for the selected build's agent
   */
  protected readonly plansForSelectedAgent = computed((): UpgradePlan[] => {
    if (!this.selectedBuild) {
      return [];
    }

    // Filter from locally stored plans for proper change detection
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    return this.availablePlans.filter((plan) => plan.agentId === this.selectedBuild!.agentId);
  });

  /**
   * Handle upgrade plan change
   * Recalculates disc scores and build score with new plan's priorities/breakpoints
   */
  async onUpgradePlanChange(planId: string | undefined): Promise<void> {
    if (!this.selectedBuild) {
      return;
    }

    try {
      // Update the build with the new active plan ID (BUG-17: the select no longer writes into the stored build)
      await this.buildService.updateBuild(this.selectedBuild.id, {
        activeUpgradePlanId: planId,
      });

      this.clearScoreCaches();
    } catch (error) {
      console.error('Error updating build with upgrade plan:', error);
    }
  }

  // Share image helper methods

  protected readonly isRuptureAgent = computed((): boolean => {
    if (!this.selectedBuild) return false;
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    return agent?.specialty === 'Rupture';
  });

  /**
   * Armorer agents show Sharpness (which auto-accumulates) in place of Energy Regen.
   */
  protected readonly isArmorerAgent = computed((): boolean => {
    if (!this.selectedBuild) return false;
    // selectedBuild was checked above; TS drops that narrowing inside the callback
    const agent = this.referenceAgents.find((a) => a.id === this.selectedBuild!.agentId);
    return agent?.specialty === 'Armorer';
  });

  getMainStats(): Array<{ iconName: string; label: string; value: string }> {
    if (!this.selectedBuild) return [];

    const stats = this.selectedBuild.calculatedStats;
    return [
      { iconName: 'HP', label: 'HP', value: String(stats.hp) },
      // Armorers show Laceration DMG where ATK would normally sit
      ...(this.isArmorerAgent()
        ? [{ iconName: 'Laceration_DMG', label: 'Lac', value: `${stats.lacerationDamage ?? 0}%` }]
        : [{ iconName: 'ATK', label: 'ATK', value: String(stats.atk) }]),
      { iconName: 'DEF', label: 'DEF', value: String(stats.def) },
      { iconName: 'CRIT_Rate', label: 'CRIT', value: `${stats.critRate}%` },
      { iconName: 'CRIT_DMG', label: 'CD', value: `${stats.critDmg}%` },
      { iconName: 'Impact', label: 'Impact', value: String(stats.impact) },
      {
        iconName: 'Anomaly_Mastery',
        label: 'AM',
        value: String(stats.anomalyMastery),
      },
      {
        iconName: 'Anomaly_Proficiency',
        label: 'AP',
        value: String(stats.anomalyProficiency),
      },
      { iconName: 'PEN_Ratio', label: 'PEN%', value: `${stats.penRatio}%` },
      // Conditionally show Sheer Force (Rupture), Sharpness (Armorer), or Energy Regen (others)
      ...(this.isRuptureAgent()
        ? [{ iconName: 'Sheer_Force', label: 'SF', value: String(stats.sheerForce || 0) }]
        : this.isArmorerAgent()
          ? [
              {
                iconName: 'Automatic_Sharpness_Accumulation',
                label: 'ASA',
                value: String(stats.sharpnessAutoAccumulation ?? 0),
              },
            ]
          : [{ iconName: 'Energy_Regen', label: 'ER', value: `${stats.energyRegen}%` }]),
    ];
  }

  getWEngineStats(): Array<{ iconName: string; label: string; value: string }> {
    if (!this.selectedBuild?.equippedWEngine) return [];

    const wEngine = this.selectedBuild.equippedWEngine;
    const stats: Array<{ iconName: string; label: string; value: string }> = [];

    // Add the base stat - Armorer W-Engines carry Base DEF where others have Base ATK
    const isDefBase = wEngine.baseStatType === 'DEF';
    stats.push({
      iconName: isDefBase ? 'DEF' : 'ATK',
      label: isDefBase ? 'Base DEF' : 'Base ATK',
      value: String(wEngine.baseAtk),
    });

    // Add substat
    if (wEngine.subStat) {
      const statTypeMap: Record<string, string> = {
        'ATK%': 'ATK',
        'HP%': 'HP',
        'DEF%': 'DEF',
        CRIT_Rate: 'CRIT_Rate',
        CRIT_DMG: 'CRIT_DMG',
        PEN_Ratio: 'PEN_Ratio',
        Energy_Regen: 'Energy_Regen',
        Impact: 'Impact',
        Anomaly_Proficiency: 'Anomaly_Proficiency',
      };

      const iconName = statTypeMap[wEngine.subStat.type] || wEngine.subStat.type;
      const isPercent =
        wEngine.subStat.type.includes('%') ||
        wEngine.subStat.type === 'CRIT_Rate' ||
        wEngine.subStat.type === 'CRIT_DMG' ||
        wEngine.subStat.type === 'PEN_Ratio' ||
        wEngine.subStat.type === 'Energy_Regen' ||
        wEngine.subStat.type === 'Anomaly_Mastery';

      stats.push({
        iconName: iconName,
        label: this.formatWEngineStatType(wEngine.subStat.type),
        value: isPercent ? `${wEngine.subStat.value}%` : String(wEngine.subStat.value),
      });
    }

    return stats;
  }

  // Format W-Engine substat value with % only for percentage stats
  formatWEngineSubstatValue(subStat: { type: string; value: number }): string {
    const isPercent =
      subStat.type.includes('%') ||
      subStat.type === 'CRIT_Rate' ||
      subStat.type === 'CRIT_DMG' ||
      subStat.type === 'PEN_Ratio' ||
      subStat.type === 'Energy_Regen' ||
      subStat.type === 'Anomaly_Mastery' ||
      subStat.type === 'Impact';

    return isPercent ? `${subStat.value}%` : String(subStat.value);
  }

  getDiscSetByName(name: string): DiscSet | undefined {
    return this.discSetsByName().get(name);
  }

  getWEngineIconPath(wengine: any): string {
    // Check if desktop using multiple signals
    // Only show MP4s on true desktop devices, not mobile/tablet
    const isDesktop = this.mediaQueries.isDesktopDevice();

    if (isDesktop && wengine.icon) {
      // Try animated version first
      // Extract base filename from icon path
      // e.g., "assets/data/images/wengines/Weapon_S_1051.webp" -> "Weapon_S_1051"
      const iconPath = wengine.icon;
      const fileName =
        iconPath
          .split('/')
          .pop()
          ?.replace(/\.(webp|png)$/, '') || '';

      if (fileName) {
        // Add ngsw-bypass query parameter to prevent service worker from caching MP4s
        return `assets/data/images/wengine-gifs/${fileName}.mp4?ngsw-bypass=true`;
      }
    }

    // Fallback to static icon
    return wengine.icon || '';
  }

  isWEngineAnimated(wengine: any): boolean {
    if (!wengine?.icon) {
      return false;
    }

    // Don't try to animate if the video previously failed to load
    const videoKey = this.getWEngineIconPath(wengine);
    if (this.failedVideoLoads.has(videoKey)) {
      return false;
    }

    // Under reduced motion the static icon replaces the looping video (slice 4.4 decision)
    return this.mediaQueries.isDesktopDevice() && !this.mediaQueries.prefersReducedMotion();
  }

  onWEngineVideoError(event: any, wengine: any): void {
    // If animated video fails to load, mark it as failed and hide the video element
    // The template will automatically show the static image instead
    const videoKey = this.getWEngineIconPath(wengine);
    this.failedVideoLoads.add(videoKey);

    // Hide the video element that failed
    event.target.style.display = 'none';

    console.warn(`Failed to load W-Engine video: ${videoKey}, falling back to static image`);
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
    const existingSubStats = existingDisc.subStats.map((s) => ({
      type: s.type,
      // Widened, not narrowed: the padding rows below hold ''
      value: s.value as string | number,
    }));

    // Pad with empty substats to always have 4 slots
    while (existingSubStats.length < 4) {
      existingSubStats.push({ type: '' as SubStatType, value: '' });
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
}
