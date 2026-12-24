import {
  getDiscFormSubstatError,
  getDiscValidationErrors,
  hasValidationErrors,
  parseDecimalInput,
} from './disc-validation';
import { Disc, MainStatType, SubStatType } from '../models/disc.model';
import { DiscSlot } from '../models/agent.model';

describe('getDiscFormSubstatError', () => {
  const valid = [
    { type: 'CRIT_Rate', value: '7.2' }, // 3 rolls
    { type: 'CRIT_DMG', value: 14.4 }, // 3 rolls
    { type: 'ATK%', value: '3' }, // 1 roll
    { type: 'HP', value: 112 }, // 1 roll
  ];

  it('accepts four substats with 8 rolls in total', () => {
    expect(getDiscFormSubstatError(valid)).toBeNull();
  });

  it('accepts 9 rolls in total', () => {
    expect(getDiscFormSubstatError([...valid.slice(0, 3), { type: 'HP', value: '224' }])).toBeNull();
  });

  it('blocks a row without a type, as BUG-25 saved it', () => {
    expect(getDiscFormSubstatError([...valid.slice(0, 3), { type: '', value: '' }])).toBe(
      'Choose a type and enter a value for all 4 substats.',
    );
  });

  it('blocks a row with a value of 0 and fewer than 4 rows', () => {
    const message = 'Choose a type and enter a value for all 4 substats.';
    expect(getDiscFormSubstatError([...valid.slice(0, 3), { type: 'HP', value: 0 }])).toBe(message);
    expect(getDiscFormSubstatError(valid.slice(0, 3))).toBe(message);
  });

  it('blocks a substat outside 1 to 6 rolls', () => {
    expect(getDiscFormSubstatError([{ type: 'CRIT_Rate', value: 16.8 }, ...valid.slice(1)])).toBe(
      'CRIT Rate has 7 rolls. Each substat has 1 to 6 rolls on an S-rank +15 disc.',
    );
    expect(getDiscFormSubstatError([...valid.slice(0, 3), { type: 'HP', value: 4.8 }])).toBe(
      'HP has 0 rolls. Each substat has 1 to 6 rolls on an S-rank +15 disc.',
    );
  });

  it('reads a comma as the decimal point, as the save does (BUG-32)', () => {
    const comma = valid.map((row) =>
      typeof row.value === 'string' ? { ...row, value: row.value.replace('.', ',') } : row,
    );
    expect(comma[0].value).toBe('7,2');
    expect(getDiscFormSubstatError(comma)).toBeNull();
  });

  it('blocks a 7-roll total (the Astra Yao Drive 5 case in the BUG-27 row)', () => {
    const astraDrive5 = [
      { type: 'HP', value: 224 },
      { type: 'CRIT_DMG', value: 9.6 },
      { type: 'ATK', value: 38 },
      { type: 'Anomaly_Proficiency', value: 9 },
    ];
    expect(getDiscFormSubstatError(astraDrive5)).toBe('Substat rolls total 7. An S-rank +15 disc has 8 or 9 in total.');
  });
});

describe('parseDecimalInput (BUG-32)', () => {
  it('reads a comma or a point as the decimal point', () => {
    expect(parseDecimalInput('4,8')).toBe(4.8);
    expect(parseDecimalInput('4.8')).toBe(4.8);
    expect(parseDecimalInput('112')).toBe(112);
  });

  it('parses like parseFloat otherwise', () => {
    expect(parseDecimalInput('4.')).toBe(4);
    expect(parseDecimalInput('')).toBeNaN();
    expect(parseDecimalInput('abc')).toBeNaN();
  });
});

function disc(overrides: Partial<Disc> = {}): Disc {
  return {
    uid: 'disc-1',
    slot: 'Drive4' as DiscSlot,
    set: 'Woodpecker Electro',
    rarity: 'S',
    level: 15,
    mainStat: { type: 'CRIT_DMG' as MainStatType, value: 48 },
    subStats: [],
    lock: false,
    ...overrides,
  };
}

function sub(type: string, value: number) {
  return { type: type as SubStatType, value };
}

describe('disc-validation', () => {
  describe('typeless substats', () => {
    /**
     * The disc form always renders four substat rows and pads unused ones with
     * { type: '', value: '' }. A value typed into a row whose stat was never
     * picked used to persist that blank type, which matches no weight table
     * entry and is scored as a wasted stat - quietly lowering the build rating
     * for gear that is actually fine.
     */
    it('reports a substat saved without a stat type', () => {
      const d = disc({ subStats: [sub('', 112)] });

      expect(getDiscValidationErrors(d)).toEqual(['1 substat has no stat type selected']);
    });

    it('pluralises when several substats have no type', () => {
      const d = disc({ subStats: [sub('', 112), sub('', 15)] });

      expect(getDiscValidationErrors(d)).toEqual(['2 substats have no stat type selected']);
    });

    it('marks a disc with a typeless substat as invalid', () => {
      expect(hasValidationErrors(disc({ subStats: [sub('', 112)] }))).toBe(true);
    });

    it('accepts the same substat once its type is set', () => {
      const d = disc({ subStats: [sub('HP', 112)] });

      expect(getDiscValidationErrors(d)).toEqual([]);
      expect(hasValidationErrors(d)).toBe(false);
    });

    /**
     * Several typeless rows share the empty string, so a naive duplicate check
     * would also report them as duplicate substats. Only the missing-type error
     * should fire.
     */
    it('does not also report typeless substats as duplicates', () => {
      const errors = getDiscValidationErrors(disc({ subStats: [sub('', 112), sub('', 15), sub('CRIT_Rate', 9.6)] }));

      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('no stat type selected');
    });
  });

  describe('existing rules still hold', () => {
    it('accepts a well-formed disc', () => {
      const d = disc({
        subStats: [sub('CRIT_Rate', 9.6), sub('HP', 112), sub('DEF%', 9.6), sub('PEN', 9)],
      });

      expect(getDiscValidationErrors(d)).toEqual([]);
    });

    it('reports duplicate substats', () => {
      const errors = getDiscValidationErrors(disc({ subStats: [sub('CRIT_Rate', 9.6), sub('CRIT_Rate', 7.2)] }));

      expect(errors.some((e) => e.includes('Duplicate'))).toBe(true);
    });

    it('reports a main stat that also appears as a substat', () => {
      const errors = getDiscValidationErrors(
        disc({
          mainStat: { type: 'CRIT_DMG' as MainStatType, value: 48 },
          subStats: [sub('CRIT_DMG', 14.4)],
        }),
      );

      expect(errors.some((e) => e.includes('cannot be both'))).toBe(true);
    });

    it('accepts a disc with no substats at all', () => {
      expect(getDiscValidationErrors(disc({ subStats: [] }))).toEqual([]);
    });
  });
});
