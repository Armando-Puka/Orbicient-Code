// The first Orbicient fork issued its browser sessions under orbicient_session in place of
// t3_session, with the same port and instance suffixes. Those cookies keep signing browsers in;
// the session endpoint then re-issues them under T3's name.
const T3_SESSION_COOKIE_BASE = "t3_session";
const ORBICIENT_SESSION_COOKIE_BASE = "orbicient_session";

/** The first fork's name for this server's session cookie, or undefined for any other cookie. */
export const orbicientSessionCookieName = (cookieName: string): string | undefined =>
  cookieName.startsWith(T3_SESSION_COOKIE_BASE)
    ? ORBICIENT_SESSION_COOKIE_BASE + cookieName.slice(T3_SESSION_COOKIE_BASE.length)
    : undefined;
