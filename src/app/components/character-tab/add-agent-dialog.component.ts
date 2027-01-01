import { NgIcon, provideIcons } from '@ng-icons/core';
import { phosphorXBold } from '@ng-icons/phosphor-icons/bold';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Agent } from '../../models/agent.model';
import { AgentBuild, BuildService } from '../../services/build.service';
import { ModalDialogDirective } from '../../directives/modal-dialog.directive';

/** The Add Agent search: the term in the agent's name, element or specialty. */
function agentMatchesSearch(a: Agent, searchKey: string): boolean {
  const nameMatch = a.name.toLowerCase().includes(searchKey);
  const elementMatch = a.element.toLowerCase().includes(searchKey);
  const specialtyMatch = a.specialty.toLowerCase().includes(searchKey);
  if (!nameMatch && !elementMatch && !specialtyMatch) {
    return false;
  }
  return true;
}

/** The Add Agent element filters: the multi-select icons (desktop) and the single select (mobile fallback). */
function agentMatchesElement(a: Agent, elementFilters: ReadonlySet<string>, elementFilter: string): boolean {
  // Multi-select element filter (desktop) - if any selected, agent must match one of them
  if (elementFilters.size > 0 && !elementFilters.has(a.element)) {
    return false;
  }
  // Single-select element filter (mobile fallback)
  if (elementFilter && a.element !== elementFilter) {
    return false;
  }
  return true;
}

/** The Add Agent specialty filters, as the element filters. */
function agentMatchesSpecialty(a: Agent, specialtyFilters: ReadonlySet<string>, specialtyFilter: string): boolean {
  // Multi-select specialty filter (desktop) - if any selected, agent must match one of them
  if (specialtyFilters.size > 0 && !specialtyFilters.has(a.specialty)) {
    return false;
  }
  // Single-select specialty filter (mobile fallback)
  if (specialtyFilter && a.specialty !== specialtyFilter) {
    return false;
  }
  return true;
}

/**
 * The Add Agent dialog of the character tab (NG-15, slice 4.10d). It stays alive with the tab, so the filters and the
 * sort persist between openings as before; the tab opens it and selects the build it creates.
 */
@Component({
  selector: 'app-add-agent-dialog',
  imports: [NgIcon, FormsModule, ModalDialogDirective],
  viewProviders: [provideIcons({ phosphorXBold })],
  templateUrl: './add-agent-dialog.component.html',
  styleUrl: './add-agent-dialog.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddAgentDialogComponent {
  private readonly buildService = inject(BuildService);
  private readonly cdr = inject(ChangeDetectorRef);

  // Read through the accessors below, under the names the moved code uses
  readonly referenceAgentsInput = input.required<Agent[]>({ alias: 'referenceAgents' });
  readonly buildsInput = input.required<AgentBuild[]>({ alias: 'builds' });
  /** Element icon by agent id (the tab's map, which its builds list uses too) */
  readonly agentElementIcons = input.required<Map<string, string | undefined>>();
  /**
   * The tab's selectBuild, called with the new build as before. A function rather than an output: an output emitted
   * after the tab is destroyed (a route change while the build is being created) is dropped, the call is not.
   */
  readonly selectBuildInput = input.required<(build: AgentBuild) => Promise<void>>({ alias: 'selectBuild' });

  get referenceAgents(): Agent[] {
    return this.referenceAgentsInput();
  }
  get builds(): AgentBuild[] {
    return this.buildsInput();
  }
  private get selectBuild(): (build: AgentBuild) => Promise<void> {
    return this.selectBuildInput();
  }

  // Held in signals, so this OnPush view follows a change made from outside (the tab's Enter handler, the tests)
  private readonly showAddAgentModalState = signal(false);
  get showAddAgentModal(): boolean {
    return this.showAddAgentModalState();
  }
  set showAddAgentModal(value: boolean) {
    this.showAddAgentModalState.set(value);
  }
  private readonly selectedAgentForAddState = signal<Agent | null>(null);
  get selectedAgentForAdd(): Agent | null {
    return this.selectedAgentForAddState();
  }
  set selectedAgentForAdd(value: Agent | null) {
    this.selectedAgentForAddState.set(value);
  }

  // Agent picker filters (multi-select for desktop), feeding filteredAgents; the sets are replaced, never changed in place
  protected readonly agentElementFilters = signal<ReadonlySet<string>>(new Set());
  protected readonly agentSpecialtyFilters = signal<ReadonlySet<string>>(new Set());
  protected readonly agentRarityFilter = signal('');
  protected readonly agentSortBy = signal('name');
  protected readonly agentSearchTerm = signal(''); // Search by agent name

  // Legacy single-select filters (for mobile dropdowns)
  protected readonly agentElementFilter = signal('');
  protected readonly agentSpecialtyFilter = signal('');

  // Click guard flag to prevent double-clicking
  private isProcessingAgentAction = false;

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
      if (searchKey && !agentMatchesSearch(a, searchKey)) {
        return false;
      }
      if (!agentMatchesElement(a, elementFilters, elementFilter)) {
        return false;
      }
      if (!agentMatchesSpecialty(a, specialtyFilters, specialtyFilter)) {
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

  trackByAgentId(_index: number, agent: Agent): string {
    return agent.id;
  }
}
