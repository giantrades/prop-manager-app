import { describe, expect, it } from 'vitest';
import { getMagicLinkRedirectTo } from '../authRedirect.js';

describe('magic link redirect', () => {
  it('returns to the same local route without carrying query/hash data', () => {
    expect(getMagicLinkRedirectTo({
      origin: 'http://localhost:5175',
      pathname: '/strategy-research',
      search: '?temporary=value',
      hash: '#fragment',
    })).toBe('http://localhost:5175/strategy-research');
  });

  it('keeps the production origin when requested from production', () => {
    expect(getMagicLinkRedirectTo({
      origin: 'https://giantrades.netlify.app',
      pathname: '/strategy-research',
    })).toBe('https://giantrades.netlify.app/strategy-research');
  });
});
