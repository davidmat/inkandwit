/**
 * What a member's store adds to the environment it answers with (decision 1005). The Worker's own
 * environment never has either, so neither can be sent from outside.
 */
interface Env {
  /** Inside a member's store only: the member the door named, put there by the store itself. */
  MEMBER?: string;
  /** Inside a member's store only: the register's database, where `DB` is the store's. */
  REGISTER?: D1Database;
}
