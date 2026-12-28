import { isEffectiveSubstat } from './effective-substat';

describe('isEffectiveSubstat (LOGIC-26)', () => {
  const weights = { 'ATK%': 1, ATK: 0.17, CRIT_Rate: 1, CRIT_DMG: 1, PEN: 0.17, 'HP%': 0 };

  it('counts a stat whose exact type has a weight above 0', () => {
    expect(isEffectiveSubstat('ATK%', '1011', weights)).toBe(true);
    expect(isEffectiveSubstat('ATK', '1011', weights)).toBe(true);
    expect(isEffectiveSubstat('PEN', '1011', weights)).toBe(true);
  });

  it('does not count a weight of 0 or a missing weight', () => {
    expect(isEffectiveSubstat('HP%', '1011', weights)).toBe(false);
    expect(isEffectiveSubstat('DEF%', '1011', weights)).toBe(false);
  });

  it('does not count a percent stat through its flat sibling', () => {
    // Robin and Zhao: flat ATK has weight, ATK% has none
    expect(isEffectiveSubstat('ATK%', '1661', { ATK: 0.17, CRIT_Rate: 1 })).toBe(false);
  });

  it("always counts Miyabi's Anomaly Proficiency", () => {
    expect(isEffectiveSubstat('Anomaly_Proficiency', '1091', { CRIT_Rate: 1 })).toBe(true);
    expect(isEffectiveSubstat('Anomaly_Proficiency', '1011', { CRIT_Rate: 1 })).toBe(false);
  });

  it('falls back to the legacy priority list when the build type has no weights', () => {
    expect(isEffectiveSubstat('CRIT_Rate', '9999', {}, ['CRIT_Rate'])).toBe(true);
    expect(isEffectiveSubstat('ATK%', '9999', {}, ['CRIT_Rate'])).toBe(false);
    expect(isEffectiveSubstat('ATK%', '9999', {})).toBe(false);
  });
});
