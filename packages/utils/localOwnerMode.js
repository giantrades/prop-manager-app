const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Local development owner shortcut. Never active in production builds:
 * DEV is false after Vite build and the flag is opt-in via .env.local.
 */
export function isLocalOwnerMode(env, hostname) {
  return Boolean(
    env?.DEV === true
    && env?.VITE_LOCAL_OWNER_MODE === '1'
    && LOCAL_HOSTNAMES.has(String(hostname || '').toLowerCase()),
  );
}
