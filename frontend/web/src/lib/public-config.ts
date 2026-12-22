/**
 * Keys the browser needs, all meant to be public (each is restricted on its own service's side:
 * the Mapbox token to Realm's URLs, Firebase's web config to Realm's domain). Missing ones turn
 * their feature off instead of breaking the page.
 */
export const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? "";

/** Google Maps (restricted to Realm's domains in Google Cloud). Wins over Mapbox when set. */
export const GOOGLE_MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY ?? "";
/** Optional: a Map ID from Google Cloud's map styling, to give the maps Realm's own look. */
export const GOOGLE_MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAP_ID ?? "";

/**
 * Which maps Realm draws: Google when its key is set, otherwise Mapbox, otherwise the free maps
 * (OpenStreetMap data from OpenFreeMap, with place search through Realm's own API). No key needed.
 */
export const MAP_PROVIDER: "google" | "mapbox" | "osm" = GOOGLE_MAPS_KEY
  ? "google"
  : MAPBOX_TOKEN
    ? "mapbox"
    : "osm";
export const MAPS_ON = true;

export const FIREBASE =
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY &&
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID &&
  process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID &&
  process.env.NEXT_PUBLIC_FIREBASE_APP_ID &&
  process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY
    ? {
        apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
        appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
        vapidKey: process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY,
      }
    : null;

/**
 * The review account the Demo button signs in with, from the build settings NEXT_PUBLIC_REVIEW_EMAIL and
 * NEXT_PUBLIC_REVIEW_CODE (set on the server). Null, and no button, unless both are right.
 */
const reviewEmail = (process.env.NEXT_PUBLIC_REVIEW_EMAIL ?? "").trim();
const reviewCode = (process.env.NEXT_PUBLIC_REVIEW_CODE ?? "").trim();
export const DEMO =
  reviewEmail.includes("@") && /^\d{4}$/.test(reviewCode)
    ? { login: reviewEmail, emailCode: reviewCode }
    : null;

/**
 * Whether the website shows anything about passwords. "off" hides them everywhere (sign-up,
 * settings, forgot and reset, help, admin) and uses emailed codes instead; nothing is removed.
 * Set it to the same value as the server's REALM_PASSWORD_SIGN_IN.
 */
export const PASSWORDS_ON = process.env.NEXT_PUBLIC_PASSWORD_SIGN_IN !== "off";

/**
 * For the course, remove after it. "on" shows Realm Helper (the AI message helper) in the
 * website's Messages. Built from the server's COURSE_DEMO_MODE, so one switch turns it off.
 */
export const COURSE_DEMO = process.env.NEXT_PUBLIC_COURSE_DEMO === "on";
