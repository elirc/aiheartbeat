// Public store API of "@pulse/shared/db" — exactly the exports listed in
// DESIGN.md ("Database (schema v1)"). Dashboard and runner code against these.

export { openDb, closeDb } from "./connection.js";
export {
  createPulse,
  finishPulse,
  setPulsePrompt,
  getPulse,
  listPulses,
  getRunningPulse,
  getLastFinishedPulse,
  failStaleRunningPulses,
  claimPulseStart,
} from "./pulses.js";
export {
  createTicket,
  updateTicket,
  commentTicket,
  closeTicket,
  getTicketByKey,
  listTickets,
  countTickets,
  listTicketEvents,
} from "./tickets.js";
export { insertFinding, listFindings } from "./findings.js";
export {
  insertAction,
  getAction,
  listActions,
  countActions,
  claimAction,
  finalizeAction,
  decideAction,
  failStaleExecutingActions,
} from "./actions.js";
export { requestPulse, consumePulseRequest, hasPendingPulseRequest } from "./requests.js";
export { setMeta, getMeta } from "./meta.js";
