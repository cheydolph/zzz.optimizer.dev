import { NgIcon, provideIcons } from '@ng-icons/core';
import { phosphorCheckBold, phosphorWarningBold } from '@ng-icons/phosphor-icons/bold';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Agent, BaseStats, MindscapeData } from '../../models/agent.model';
import { isBreakpointStatKey } from '../../constants/stat-keys';
import { AgentBuild } from '../../services/build.service';
import { StatCalculatorService } from '../../services/stat-calculator.service';
import { BuildRating, FeedbackItem } from '../../constants/disc-scoring';

/** The build rating as the character tab computes it (`buildScore`). */
export interface BuildScoreView {
  score: number;
  rating: BuildRating;
  ratingClass: string;
}

/** The Substat Breakdown as the character tab computes it (`substatBreakdown`; the share image reads it too). */
export interface SubstatBreakdownView {
  breakdown: Array<{
    name: string;
    value: string;
    isPercent: boolean;
    rollCount: number;
    isPriority: boolean;
  }>;
  totalEffectiveSubstats: number;
}

/**
 * The build summary panel of the character tab (NG-15, slice 4.10d): the build rating, How to Improve, the active
 * W-Engine, mindscape, passive and set bonuses with their toggles, and the Substat Breakdown. The rating, the feedback
 * and the breakdown come from the tab (the share image reads them too); the bonus lists are computed here.
 */
@Component({
  selector: 'app-build-summary',
  imports: [NgIcon, FormsModule],
  viewProviders: [provideIcons({ phosphorCheckBold, phosphorWarningBold })],
  templateUrl: './build-summary.component.html',
  styleUrl: './build-summary.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuildSummaryComponent {
  private readonly statCalculator = inject(StatCalculatorService);

  // Read through the accessors below, under the names the moved code uses
  // The tab renders the panel only inside its @if (selectedBuild), whose narrowing the moved markup relies on
  readonly selectedBuildInput = input.required<AgentBuild>({ alias: 'selectedBuild' });
  readonly referenceAgentsInput = input.required<Agent[]>({ alias: 'referenceAgents' });
  readonly mindscapeDataInput = input.required<MindscapeData | null>({ alias: 'mindscapeData' });
  readonly inGameStatsModeInput = input.required<boolean>({ alias: 'inGameStatsMode' });
  /** Whether the stat calculator's and scoring's data has settled (the bonus lists recompute when it has) */
  readonly referenceDataReady = input.required<boolean>();
  readonly buildScore = input.required<BuildScoreView | null>();
  readonly buildFeedback = input.required<FeedbackItem[]>();
  readonly isWEngineSpecialtyMatch = input.required<boolean>();
  readonly substatBreakdown = input.required<SubstatBreakdownView>();
  // The tab keeps the hint's state, so it survives leaving the builds tab as before
  readonly showBuildRatingHintInput = input.required<boolean>({ alias: 'showBuildRatingHint' });
  readonly showBuildRatingHintChange = output<boolean>();
  // The toggles are the tab's state too (it sets them when a build is selected and in In-Game Stats mode); two-way
  // bound as an input and its Change output, as the rating hint
  readonly includeWEngineBonusesInput = input.required<boolean>({ alias: 'includeWEngineBonuses' });
  readonly includeWEngineBonusesChange = output<boolean>();
  readonly includeMindscapeBonusesInput = input.required<boolean>({ alias: 'includeMindscapeBonuses' });
  readonly includeMindscapeBonusesChange = output<boolean>();
  readonly includePassiveBonusesInput = input.required<boolean>({ alias: 'includePassiveBonuses' });
  readonly includePassiveBonusesChange = output<boolean>();
  readonly includeSetBonusesInput = input.required<boolean>({ alias: 'includeSetBonuses' });
  readonly includeSetBonusesChange = output<boolean>();
  // A checkbox changed (after its two-way binding has written the tab's value)
  readonly wEngineBonusesToggled = output<void>();
  readonly mindscapeBonusesToggled = output<void>();
  readonly passiveBonusesToggled = output<void>();
  readonly setBonusesToggled = output<void>();

  get selectedBuild(): AgentBuild {
    return this.selectedBuildInput();
  }
  get referenceAgents(): Agent[] {
    return this.referenceAgentsInput();
  }
  private get mindscapeData(): MindscapeData | null {
    return this.mindscapeDataInput();
  }
  get inGameStatsMode(): boolean {
    return this.inGameStatsModeInput();
  }
  get showBuildRatingHint(): boolean {
    return this.showBuildRatingHintInput();
  }
  set showBuildRatingHint(value: boolean) {
    this.showBuildRatingHintChange.emit(value);
  }
  get includeWEngineBonuses(): boolean {
    return this.includeWEngineBonusesInput();
  }
  set includeWEngineBonuses(value: boolean) {
    this.includeWEngineBonusesChange.emit(value);
  }
  get includeMindscapeBonuses(): boolean {
    return this.includeMindscapeBonusesInput();
  }
  set includeMindscapeBonuses(value: boolean) {
    this.includeMindscapeBonusesChange.emit(value);
  }
  get includePassiveBonuses(): boolean {
    return this.includePassiveBonusesInput();
  }
  set includePassiveBonuses(value: boolean) {
    this.includePassiveBonusesChange.emit(value);
  }
  get includeSetBonuses(): boolean {
    return this.includeSetBonusesInput();
  }
  set includeSetBonuses(value: boolean) {
    this.includeSetBonusesChange.emit(value);
  }

  // The tab saves the toggles (it owns them and has the new value as soon as the checkbox changes): tell it
  onWEngineBonusesToggle(): void {
    this.wEngineBonusesToggled.emit();
  }

  onMindscapeBonusesToggle(): void {
    this.mindscapeBonusesToggled.emit();
  }

  onPassiveBonusesToggle(): void {
    this.passiveBonusesToggled.emit();
  }

  onSetBonusesToggle(): void {
    this.setBonusesToggled.emit();
  }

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
          return undefined;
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

  private getStatValueFromStats(stats: BaseStats, statKey: string): number {
    return isBreakpointStatKey(statKey) ? stats[statKey] : 0;
  }

  protected readonly setBonuses = computed((): string[] => {
    this.referenceDataReady();
    if (!this.selectedBuild) return [];
    return this.statCalculator.getSetBonuses(this.selectedBuild.equippedDiscs, this.selectedBuild.enabledDiscs ?? {});
  });

  protected readonly fourPcEffectBonuses = computed((): string[] => {
    this.referenceDataReady();
    if (!this.selectedBuild) return [];
    const build = this.selectedBuild;
    const agent = this.referenceAgents.find((a) => a.id === build.agentId);
    if (!agent) return [];

    // The build's own toggles and enabled discs, as BuildService passes them to calculateFinalStats (LOGIC-09)
    return this.statCalculator.get4pcEffectBonuses(
      build.equippedDiscs,
      agent,
      build.equippedWEngine || null,
      build.mindscapeLevel || 0,
      build.wEngineRefinement || 1,
      build.includeWEngineBonuses ?? true,
      build.includeMindscapeBonuses ?? true,
      build.includePassiveBonuses ?? true,
      build.enabledDiscs ?? {},
      build.includeSetBonuses ?? true,
      build.include4pcBonuses ?? true,
    );
  });

  // Index tracking on purpose: the bonus lists, the Substat Breakdown rows and the feedback list are rebuilt whole
  // for one build and never reorder, and their items have no stable id.
  trackByBonusIndex(index: number, _bonus: unknown): number {
    return index;
  }

  trackByFeedbackIndex(index: number, _item: FeedbackItem): number {
    return index;
  }
}
