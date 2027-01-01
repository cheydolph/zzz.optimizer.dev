import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  phosphorArrowUpBold,
  phosphorCaretDownBold,
  phosphorDotsSixVerticalBold,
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
import { FormsModule } from '@angular/forms';
import { DragDropModule, CdkDragDrop, moveItemInArray } from '@angular/cdk/drag-drop';
import { Subject, takeUntil, debounceTime, distinctUntilChanged, firstValueFrom } from 'rxjs';
import { Agent, DiscSlot, MindscapeData } from '../../models/agent.model';
import { isEffectiveSubstat } from '../../utils/effective-substat';
import { WEngine } from '../../models/wengine.model';
import { Disc, SubStatType } from '../../models/disc.model';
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
import { StatCalculatorService } from '../../services/stat-calculator.service';
import { ScoringService } from '../../services/scoring.service';
import { ImagePreloaderService } from '../../services/image-preloader.service';
import { DataMappingService } from '../../services/data-mapping.service';
import { DataFileService } from '../../services/data-file.service';
import { MediaQueryService } from '../../services/media-query.service';
import { DiscRating, BuildRating, FeedbackItem } from '../../constants/disc-scoring';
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
import { getDiscValidationErrors, hasValidationErrors } from '../../utils/disc-validation';
import { OWNING_UID_STORAGE_KEY, UID_HISTORY_STORAGE_KEY } from '../../constants/storage-keys';
import { describeUidImportError, UidImportError, UID_IMPORT_MESSAGES } from '../../utils/uid-import-errors';
import { InfoDialogComponent } from '../info-dialog/info-dialog.component';
import { AddAgentDialogComponent } from './add-agent-dialog.component';
import { BuildSummaryComponent } from './build-summary.component';
import { ShareDialogComponent } from './share-dialog.component';
import { DiscDialogsComponent } from './disc-dialogs.component';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';

/** Substat Breakdown order of two percent stats: the listed ones first, in list order, then by name. */
function comparePercentStats(a: { name: string }, b: { name: string }, percentOrder: string[]): number {
  const aIndex = percentOrder.indexOf(a.name);
  const bIndex = percentOrder.indexOf(b.name);

  if (aIndex !== -1 && bIndex !== -1) {
    return aIndex - bIndex;
  }
  if (aIndex !== -1) return -1;
  if (bIndex !== -1) return 1;
  return a.name.localeCompare(b.name);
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
    AddAgentDialogComponent,
    BuildSummaryComponent,
    ShareDialogComponent,
    DiscDialogsComponent,
    ModalDialogDirective,
  ],
  viewProviders: [
    provideIcons({
      phosphorArrowUpBold,
      phosphorCaretDownBold,
      phosphorDotsSixVerticalBold,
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
  protected readonly referenceDataReady = signal(false);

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

  // Mobile responsiveness
  readonly buildHeader = viewChild('buildHeader', { read: ElementRef });
  readonly buildsGrid = viewChild('buildsGrid', { read: ElementRef });
  readonly addAgentDialog = viewChild.required(AddAgentDialogComponent);
  readonly shareDialog = viewChild.required(ShareDialogComponent);
  readonly discDialogs = viewChild.required(DiscDialogsComponent);
  isMobile: boolean = false;
  showScrollTopButton: boolean = false;
  // Whether the page is scrolled more than 300 px, as the observer in observeScrollThreshold() last reported it
  private scrolledPastThreshold = false;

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

  // Disc slots
  discSlots: DiscSlot[] = ['Drive1', 'Drive2', 'Drive3', 'Drive4', 'Drive5', 'Drive6'];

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
  private wengineSearchSubject$ = new Subject<string>();
  private readonly debouncedWEngineSearch = signal('');

  // W-Engine picker (the filters are signals, bound two-way, and feed filteredWEngines)
  showWEnginePicker = false;
  wengineSearchTerm = '';
  protected readonly wengineSpecialtyFilter = signal('');
  protected readonly wengineRarityFilter = signal('');

  // Assumptions notice
  showAssumptionsNotice = !localStorage.getItem('assumptionsAcknowledged');

  // Confirmation dialog
  showConfirmDialog = false;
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

  // Deferred callbacks (scroll-into-view, flag resets, modal
  // closes). Tracked so they can be cancelled on destroy - they capture element
  // refs and state and would otherwise run against a torn-down view if the user
  // navigates away first.
  private pendingDomTimeouts = new Set<ReturnType<typeof setTimeout>>();
  /** The pending auto-close of the UID import modal, cancelled when the modal closes or opens again. */
  private enkaAutoClose?: ReturnType<typeof setTimeout>;
  // Click guard flag to prevent double-clicking
  private isProcessingWEngineAction = false;

  // Mindscape data from mindscape-stats.json
  private readonly mindscapeDataState = signal<MindscapeData | null>(null);
  protected get mindscapeData(): MindscapeData | null {
    return this.mindscapeDataState();
  }
  protected set mindscapeData(value: MindscapeData | null) {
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

  /** selectBuild for the Add Agent dialog, which selects the build it creates */
  protected readonly selectBuildFromDialog = (build: AgentBuild): Promise<void> => this.selectBuild(build);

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

  acknowledgeAssumptions() {
    localStorage.setItem('assumptionsAcknowledged', 'true');
    this.showAssumptionsNotice = false;
    this.cdr.markForCheck();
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
    }
  }

  async onMindscapeBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeMindscapeBonuses: this.includeMindscapeBonuses,
      });
    }
  }

  async onPassiveBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includePassiveBonuses: this.includePassiveBonuses,
      });
    }
  }

  async onSetBonusesToggle() {
    // Update build with new toggle state and recalculate
    if (this.selectedBuild) {
      await this.buildService.updateBuild(this.selectedBuild.id, {
        includeSetBonuses: this.includeSetBonuses,
      });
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

  private async loadMindscapeData(): Promise<void> {
    try {
      this.mindscapeData = await this.dataFiles.load<MindscapeData>('assets/data/mindscape-stats.json');
    } catch (error) {
      console.error('Failed to load mindscape data:', error);
    }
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

    const agentId = this.selectedBuild.agentId;
    const legacyPriorityStats = this.scoringService.getAgentBreakpoints(agentId)?.priorityStats;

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

      // The shared rule (LOGIC-26): the exact stat type, not its display name, so ATK% does not count through flat ATK
      const isPriority = isEffectiveSubstat(type, agentId, buildWeights, legacyPriorityStats);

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
        return comparePercentStats(a, b, percentOrder);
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

  async unequipDisc(slot: DiscSlot, event: Event) {
    event.stopPropagation();
    if (!this.selectedBuild) return;

    try {
      await this.buildService.unequipDisc(this.selectedBuild.id, slot);
    } catch (error) {
      console.error('Error unequipping disc:', error);
    }
  }

  // Disc scoring methods
  /** getDiscScore for the share and disc dialogs (the share image, Compare and the loadout previews score with it) */
  protected readonly scoreDiscForDialogs = (disc: Disc): ScoredDisc | null => this.getDiscScore(disc);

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

  /** isPrioritySubstat for the disc dialogs, whose substat rows bold the same stats as the build view */
  protected readonly isPrioritySubstatForDialogs = (substatType: SubStatType): boolean =>
    this.isPrioritySubstat(substatType);

  // Check if a substat type is a priority stat for the selected build's agent
  // Now uses build-aware weights that adapt based on detected build type (CRIT vs Anomaly)
  isPrioritySubstat(substatType: SubStatType): boolean {
    const priority = this.prioritySubstatSource();
    if (!priority) {
      return false;
    }

    return isEffectiveSubstat(
      substatType,
      priority.agentId,
      priority.buildWeights,
      priority.breakpoints?.priorityStats,
    );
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
    [() => this.discDialogs().showLoadoutsModal, () => this.discDialogs().closeLoadoutsModal()],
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
    } else if (this.addAgentDialog().showAddAgentModal && this.addAgentDialog().selectedAgentForAdd) {
      this.addAgentDialog().addAgentBuild();
      event.preventDefault();
    } else if (this.discDialogs().showDiscForm) {
      this.discDialogs().createAndEquipDisc();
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

  trackByWEngineId(_index: number, wEngine: WEngine): string {
    return wEngine.id;
  }

  trackByDiscSlot(_index: number, slot: DiscSlot): string {
    return slot;
  }

  // Index tracking on purpose: a disc's substats are rebuilt whole for one build and never reorder, and they
  // have no stable id.
  trackBySubStatIndex(index: number, _subStat: unknown): number {
    return index;
  }

  /**
   * Both Enka services load together: every import flow needs the pair. Cached on first use; a failed import is
   * dropped so the next attempt retries.
   */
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
}
