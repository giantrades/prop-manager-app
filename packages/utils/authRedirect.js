/**
 * Keep the magic-link callback on the app route that initiated the request.
 * The Supabase redirect allowlist remains the security boundary for origins.
 */
export function getMagicLinkRedirectTo(location = window.location) {
  return new URL(location.pathname || '/', location.origin).toString();
}
