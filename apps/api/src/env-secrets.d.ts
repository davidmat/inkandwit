/** Secrets the Worker reads that `wrangler types` does not see (set by provisioning). */
interface Env {
  /** The VAPID key pair as the private key's JWK (decision 489); missing means no pushes. */
  VAPID_KEY?: string;
}
