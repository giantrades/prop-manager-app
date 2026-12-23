import { describe, expect, it } from 'vitest';
import { isLocalOwnerMode } from '../localOwnerMode.js';

describe('local owner mode', () => {
  it('enables only in development on localhost with the opt-in flag', () => {
    expect(isLocalOwnerMode({ DEV: true, VITE_LOCAL_OWNER_MODE: '1' }, 'localhost')).toBe(true);
    expect(isLocalOwnerMode({ DEV: true, VITE_LOCAL_OWNER_MODE: '1' }, '127.0.0.1')).toBe(true);
  });

  it('stays disabled in production builds and non-local hosts', () => {
    expect(isLocalOwnerMode({ DEV: false, VITE_LOCAL_OWNER_MODE: '1' }, 'localhost')).toBe(false);
    expect(isLocalOwnerMode({ DEV: true, VITE_LOCAL_OWNER_MODE: '1' }, 'giantrades.netlify.app')).toBe(false);
    expect(isLocalOwnerMode({ DEV: true, VITE_LOCAL_OWNER_MODE: '0' }, 'localhost')).toBe(false);
  });
});
