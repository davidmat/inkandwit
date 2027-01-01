import { anchors, decisionParts } from "../decisions";

/** Which part of the Decisions holds each anchor; read only on the page `/decisions`. */
export default {
  watch: ["../../decisions.md"],
  load: () => anchors(decisionParts().parts),
};
