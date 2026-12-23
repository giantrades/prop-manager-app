import { describe, expect, it } from 'vitest';
import {
  RESEARCH_FIB_LEVELS,
  RESEARCH_FIB_RATIOS,
  fibLevelForRatio,
  fibLevelLabel,
  fibLevelPrice,
  fibLevelTone,
} from '../researchFib.js';

describe('research Fibonacci levels', () => {
  it('includes negative retracements and positive extensions >100%', () => {
    expect(RESEARCH_FIB_RATIOS).toContain(-0.1111);
    expect(RESEARCH_FIB_RATIOS).toContain(-0.3471);
    expect(RESEARCH_FIB_RATIOS).toContain(1.618);
    expect(RESEARCH_FIB_RATIOS).toContain(2);
    expect(RESEARCH_FIB_RATIOS).toContain(2.618);
    expect(fibLevelLabel(-0.1111)).toBe('-11.11%');
    expect(fibLevelLabel(-0.3471)).toBe('-34.71%');
    expect(fibLevelLabel(1.618)).toBe('161.8%');
    expect(fibLevelLabel(2)).toBe('200%');
    expect(fibLevelLabel(2.618)).toBe('261.8%');
    expect(fibLevelTone(-0.1111)).toBe('negative');
    expect(fibLevelTone(-0.3471)).toBe('negative');
    expect(fibLevelTone(1.618)).toBe('extension');
  });

  it('projects negative levels beyond 0% and extensions beyond the 100% anchor', () => {
    // from = 100 (100% anchor), to = 110 (0% anchor)
    expect(fibLevelPrice(100, 110, 0)).toBe(110);
    expect(fibLevelPrice(100, 110, 0.618)).toBeCloseTo(103.82, 4);
    expect(fibLevelPrice(100, 110, 1)).toBe(100);
    expect(fibLevelPrice(100, 110, -0.1111)).toBeCloseTo(111.111, 3);
    expect(fibLevelPrice(100, 110, -0.3471)).toBeCloseTo(113.471, 3);
    expect(fibLevelPrice(100, 110, 1.618)).toBeCloseTo(93.82, 2);
    expect(fibLevelPrice(100, 110, 2)).toBeCloseTo(90, 2);
    expect(fibLevelPrice(100, 110, 2.618)).toBeCloseTo(83.82, 2);
  });

  it('has unique ratios and keeps weak-tone metadata', () => {
    expect(new Set(RESEARCH_FIB_LEVELS.map((level) => level.ratio)).size).toBe(RESEARCH_FIB_LEVELS.length);
    expect(fibLevelForRatio(0.5)?.label).toBe('50%');
    expect(fibLevelForRatio(12)).toBeNull();
  });
});
