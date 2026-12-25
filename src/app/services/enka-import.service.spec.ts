import { TestBed } from '@angular/core/testing';
import type { BaseStats } from '../models/agent.model';
import { type AgentBuild, BuildService } from './build.service';
import { DbService } from './db.service';
import { DiscLoadoutService } from './disc-loadout.service';
import { DiscService } from './disc.service';
import type { EnkaBuildData } from './enka-api.service';
import { EnkaImportService } from './enka-import.service';

/**
 * Specs for merging an Enka import over an existing build.
 *
 * The mindscape rule is the important part: Enka only reports TalentLevel for
 * agents in the player's public showcase, so a 0 means "not reported" rather
 * than "M0". Writing that 0 straight through silently destroys a hand-set
 * mindscape, and the damage is quiet - stats just come out slightly low.
 */

function existingBuild(overrides: Partial<AgentBuild> = {}): AgentBuild {
  return {
    id: 'build-1',
    agentId: '1091',
    name: 'Miyabi',
    element: 'Ether',
    specialty: 'Attack',
    level: 60,
    mindscapeLevel: 0,
    wEngineRefinement: 1,
    equippedDiscs: {},
    // hasChanges never reads the stats; an empty object stands in for them.
    calculatedStats: {} as BaseStats,
    score: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function incomingBuild(overrides: Partial<EnkaBuildData> = {}): EnkaBuildData {
  return {
    agentId: '1091',
    level: 60,
    mindscapeLevel: 0,
    wEngineRefinement: 1,
    discs: {},
    ...overrides,
  };
}

/** The private diff method these specs exercise. */
interface HasChanges {
  hasChanges(existing: AgentBuild, incoming: EnkaBuildData): boolean;
}

describe('EnkaImportService', () => {
  let service: EnkaImportService;

  function hasChanges(existing: AgentBuild, incoming: EnkaBuildData): boolean {
    // hasChanges is private; the cast reaches it without widening the public API.
    return (service as unknown as HasChanges).hasChanges(existing, incoming);
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        EnkaImportService,
        { provide: BuildService, useValue: {} },
        { provide: DiscService, useValue: {} },
        { provide: DbService, useValue: {} },
        { provide: DiscLoadoutService, useValue: {} },
      ],
    });
    service = TestBed.inject(EnkaImportService);
  });

  it('is created', () => {
    expect(service).toBeTruthy();
  });

  describe('hasChanges', () => {
    it('reports a change when the mindscape differs in either direction', () => {
      // Only showcased agents appear in an Enka response, so every reported
      // TalentLevel is real data - including 0. A difference is a difference.
      expect(hasChanges(existingBuild({ mindscapeLevel: 6 }), incomingBuild({ mindscapeLevel: 0 }))).toBe(true);
      expect(hasChanges(existingBuild({ mindscapeLevel: 0 }), incomingBuild({ mindscapeLevel: 6 }))).toBe(true);
    });

    it('reports a change when a real mindscape upgrade arrives', () => {
      const changed = hasChanges(existingBuild({ mindscapeLevel: 2 }), incomingBuild({ mindscapeLevel: 5 }));
      expect(changed).toBe(true);
    });

    it('reports a change when the agent level differs', () => {
      const changed = hasChanges(existingBuild({ level: 50 }), incomingBuild({ level: 60 }));
      expect(changed).toBe(true);
    });

    it('reports no change for an identical build', () => {
      const changed = hasChanges(
        existingBuild({ level: 60, mindscapeLevel: 3 }),
        incomingBuild({ level: 60, mindscapeLevel: 3 }),
      );
      expect(changed).toBe(false);
    });
  });
  describe('generateImportSummary', () => {
    function summary(counts: { added?: number; updated?: number; unchanged?: number; discs?: number }): string {
      const fill = <T>(n = 0, item: T) => Array.from({ length: n }, () => item);
      return service.generateImportSummary({
        newBuilds: fill(counts.added, incomingBuild()),
        updatedBuilds: fill(counts.updated, { old: existingBuild(), new: incomingBuild() }),
        unchangedBuilds: fill(counts.unchanged, existingBuild()),
        newDiscs: fill(counts.discs, {} as any),
        buildChoices: [],
      });
    }

    it('uses the singular for one of something', () => {
      expect(summary({ added: 1, updated: 1, discs: 1 })).toBe('1 new agent, 1 updated build, 1 disc');
    });

    it('uses the plural for more than one', () => {
      expect(summary({ added: 2, updated: 3, unchanged: 5, discs: 5 })).toBe(
        '2 new agents, 3 updated builds, 5 unchanged, 5 discs',
      );
    });

    it('says "0 discs" and leaves out build groups that are empty', () => {
      expect(summary({ unchanged: 4 })).toBe('4 unchanged, 0 discs');
    });

    it('never falls back to the "(s)" form', () => {
      expect(summary({ added: 1, updated: 2, discs: 1 })).not.toContain('(s)');
    });
  });
  // BUG-09 (Q8): with several builds for one agent, the import compares with the most recently edited one by
  // default, or with the one the user chose, and lists the choice.
  describe('compareBuilds with several builds for one agent', () => {
    const older = existingBuild({ id: 'old', mindscapeLevel: 1, updatedAt: new Date('2026-01-01T00:00:00Z') });
    // read back from storage, a date is its ISO string
    const newer = existingBuild({ id: 'new', mindscapeLevel: 2, updatedAt: '2026-02-01T00:00:00Z' as unknown as Date });
    const other = existingBuild({ id: 'other', agentId: '1011', name: 'Anby' });

    beforeEach(() => {
      Object.assign(TestBed.inject(BuildService), { getBuilds: () => [older, newer, other] });
      Object.assign(TestBed.inject(DiscService), {
        whenLoaded: () => Promise.resolve(),
        getDiscIndex: () => new Map(),
      });
    });

    it('updates the most recently edited build by default and lists the choice', async () => {
      const c = await service.compareBuilds([incomingBuild({ mindscapeLevel: 6 })]);
      expect(c.updatedBuilds.map((u) => u.old.id)).toEqual(['new']);
      expect(c.buildChoices).toEqual([{ agentId: '1091', builds: [older, newer], targetId: 'new' }]);
    });

    it('updates the build the user chose', async () => {
      const c = await service.compareBuilds([incomingBuild({ mindscapeLevel: 6 })], new Map([['1091', 'old']]));
      expect(c.updatedBuilds.map((u) => u.old.id)).toEqual(['old']);
      expect(c.buildChoices[0].targetId).toBe('old');
    });

    it('counts the chosen build as unchanged when it already matches', async () => {
      const c = await service.compareBuilds([incomingBuild({ mindscapeLevel: 1 })], new Map([['1091', 'old']]));
      expect(c.updatedBuilds).toEqual([]);
      expect(c.unchangedBuilds.map((b) => b.id)).toEqual(['old']);
    });

    it('lists no choice for an agent with one build', async () => {
      const c = await service.compareBuilds([incomingBuild({ agentId: '1011', mindscapeLevel: 6 })]);
      expect(c.updatedBuilds.map((u) => u.old.id)).toEqual(['other']);
      expect(c.buildChoices).toEqual([]);
    });
  });
});
