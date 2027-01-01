import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  phosphorCaretDownBold,
  phosphorCaretRightBold,
  phosphorPaletteBold,
  phosphorXBold,
} from '@ng-icons/phosphor-icons/bold';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  Injector,
  OnDestroy,
  OnInit,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, debounceTime } from 'rxjs';
import { Agent } from '../../models/agent.model';
import { Disc } from '../../models/disc.model';
import { AgentBuild, BuildService } from '../../services/build.service';
import { DiscSet } from '../../services/disc-set.service';
import { ScoringService } from '../../services/scoring.service';
import { DiscRating } from '../../constants/disc-scoring';
import { isEffectiveSubstat } from '../../utils/effective-substat';
// Type-only: the ~1,700-line canvas service is reachable only from the share modal and is
// fetched on demand in loadCanvasShareService().
import type { CanvasShareImageService, ShareImageData } from '../../services/canvas-share-image.service';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';
import type { BuildScoreView, SubstatBreakdownView } from './build-summary.component';

/** A disc's score as the tab's getDiscScore returns it. */
interface ScoredDisc {
  score: number;
  rating: DiscRating;
  ratingClass: string;
}

/**
 * The Share Build dialog of the character tab (NG-15, slice 4.10d): the image preview and its customizations. It stays
 * alive with the tab, so the options persist between openings as before; the tab's build header opens it.
 */
@Component({
  selector: 'app-share-dialog',
  imports: [NgIcon, FormsModule, ModalDialogDirective],
  viewProviders: [provideIcons({ phosphorCaretDownBold, phosphorCaretRightBold, phosphorPaletteBold, phosphorXBold })],
  templateUrl: './share-dialog.component.html',
  styleUrl: './share-dialog.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ShareDialogComponent implements OnInit, OnDestroy {
  private readonly buildService = inject(BuildService);
  private readonly scoringService = inject(ScoringService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);

  // Read through the accessors below, under the names the moved code uses
  readonly selectedBuildInput = input.required<AgentBuild | null>({ alias: 'selectedBuild' });
  readonly referenceAgentsInput = input.required<Agent[]>({ alias: 'referenceAgents' });
  readonly referenceDiscSetsInput = input.required<DiscSet[]>({ alias: 'referenceDiscSets' });
  readonly inGameStatsModeInput = input.required<boolean>({ alias: 'inGameStatsMode' });
  // The tab's computed values and scorer, called only when an image is drawn (nothing is computed while closed)
  readonly buildScoreInput = input.required<() => BuildScoreView | null>({ alias: 'buildScore' });
  readonly substatBreakdownInput = input.required<() => SubstatBreakdownView>({ alias: 'substatBreakdown' });
  readonly isArmorerAgentInput = input.required<() => boolean>({ alias: 'isArmorerAgent' });
  readonly isRuptureAgentInput = input.required<() => boolean>({ alias: 'isRuptureAgent' });
  readonly getDiscScoreInput = input.required<(disc: Disc) => ScoredDisc | null>({ alias: 'getDiscScore' });

  get selectedBuild(): AgentBuild | null {
    return this.selectedBuildInput();
  }
  get referenceAgents(): Agent[] {
    return this.referenceAgentsInput();
  }
  get referenceDiscSets(): DiscSet[] {
    return this.referenceDiscSetsInput();
  }
  get inGameStatsMode(): boolean {
    return this.inGameStatsModeInput();
  }
  private get buildScore(): () => BuildScoreView | null {
    return this.buildScoreInput();
  }
  private get substatBreakdown(): () => SubstatBreakdownView {
    return this.substatBreakdownInput();
  }
  private get isArmorerAgent(): () => boolean {
    return this.isArmorerAgentInput();
  }
  private get isRuptureAgent(): () => boolean {
    return this.isRuptureAgentInput();
  }
  private get getDiscScore(): (disc: Disc) => ScoredDisc | null {
    return this.getDiscScoreInput();
  }

  // Held in a signal, so this OnPush view follows a change made from outside (the tests) or after an await
  private readonly showShareModalState = signal(false);
  get showShareModal(): boolean {
    return this.showShareModalState();
  }
  set showShareModal(value: boolean) {
    this.showShareModalState.set(value);
  }

  readonly shareCanvasRef = viewChild<ElementRef<HTMLCanvasElement>>('shareCanvas');

  private artistCreditChange$ = new Subject<void>();
  private destroy$ = new Subject<void>();

  // Deferred callbacks (the share image, flag resets). Tracked so they can be cancelled on destroy - they capture element
  // refs and state and would otherwise run against a torn-down view if the user
  // navigates away first.
  private pendingDomTimeouts = new Set<ReturnType<typeof setTimeout>>();

  ngOnInit() {
    // Subscribe to artist credit changes with debounce
    this.artistCreditChange$
      .pipe(
        debounceTime(800), // Wait 800ms after user stops typing
        takeUntil(this.destroy$),
      )
      .subscribe(() => {
        this.onShareOptionChange();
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

  // Held in a signal, so this OnPush view follows a change made from outside (the tests) or after an await
  private readonly isGeneratingShareImageState = signal(false);
  get isGeneratingShareImage(): boolean {
    return this.isGeneratingShareImageState();
  }
  set isGeneratingShareImage(value: boolean) {
    this.isGeneratingShareImageState.set(value);
  }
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

    // Stats to highlight: the shared rule (LOGIC-26), as for the bold substats and the breakdown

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

    const legacyPriorityStats = this.scoringService.getAgentBreakpoints(build.agentId)?.priorityStats ?? [];
    const candidates = new Set([...Object.keys(buildWeights), ...legacyPriorityStats, 'Anomaly_Proficiency']);
    const priorityStats = [...candidates].filter((stat) =>
      isEffectiveSubstat(stat, build.agentId, buildWeights, legacyPriorityStats),
    );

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
    // The build that was drawn, kept for the file name after the asynchronous encode
    const build = this.selectedBuild;
    if (!build || !canvas) return;

    const agent = this.referenceAgents.find((a) => a.id === build.agentId);

    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-') // remove illegal filename chars
      .replace('T', '_')
      .slice(0, 19); // YYYY-MM-DD_HH-mm-ss

    canvas.toBlob((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = `${agent?.name || 'build'}-${build.name}-${timestamp}.png`;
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
    const input = event.target;
    if (input instanceof HTMLInputElement && input.files && input.files[0]) {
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
    const input = event.target;
    if (input instanceof HTMLInputElement && input.files && input.files[0]) {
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
    const input = event.target;
    if (input instanceof HTMLInputElement && input.files && input.files[0]) {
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

  // Format W-Engine stat type with normalization (removes trailing %)
  formatWEngineStatType(statType: string): string {
    if (!statType) return '';

    // Replace underscores with spaces
    let formatted = statType.replace(/_/g, ' ');

    // Remove trailing % since values already include the % symbol
    formatted = formatted.replace(/%$/, '');

    return formatted;
  }
}
