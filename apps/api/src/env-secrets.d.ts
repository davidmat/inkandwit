/** Secrets the Worker reads that `wrangler types` does not see (set by provisioning). */
interface Env {
  /** The VAPID key pair as the private key's JWK (decision 489); missing means no pushes. */
  VAPID_KEY?: string;
  /** The X API app's bearer token (decision 666), copied from the GitHub secret by the deploy; missing means X is read as a page. */
  X_API_BEARER_TOKEN?: string;
  /**
   * The Google OAuth client that members sign in with (decision 816), copied from the GitHub
   * secrets by the deploy; while either is missing there is no signing in with Google.
   */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /**
   * Apple's key for pushes to the iPhone app (decision 1116): the `.p8` file as it was downloaded,
   * its id and the team's, copied from the GitHub secrets by the deploy; without all three the app
   * has no notifications.
   */
  APPLE_PUSH_KEY?: string;
  APPLE_PUSH_KEY_ID?: string;
  APPLE_TEAM_ID?: string;
  /** Posts read from X a day, all members together (decision 667); unset means 2000. */
  X_DAILY_POST_LIMIT?: string;
}
