import { DurableObject } from "cloudflare:workers";

/** Trial (#552). */
export class MemberStore extends DurableObject<Env> {}
