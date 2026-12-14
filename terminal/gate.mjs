// Who may type into the shared terminal. The helper asks this for every key that arrives; nothing else decides it, so a changed
// page cannot get round it.
//
//  - The host's own keys always count, and take the keyboard from anyone who has it.
//  - A guest's keys count only while "everyone can type" is on, and only one guest types at a time: the first to type holds the
//    keyboard until they have been idle for `holdMs`; keys from anyone else are dropped meanwhile (so two people never mix their
//    letters on one prompt line).
//  - Turning "everyone can type" off takes the keyboard from a guest at once.

export const HOLD_MS = 2000;

export function createGate({ holdMs = HOLD_MS } = {}) {
  let everyone = false;
  let holder = null; // { id, role } of the person holding the keyboard
  let last = 0; // when they last typed

  const live = (now) => (holder && now - last < holdMs ? holder.id : null);

  return {
    get everyone() {
      return everyone;
    },
    /** Returns true when a guest lost the keyboard because of it. */
    setEveryone(on) {
      everyone = Boolean(on);
      if (!everyone && holder && holder.role !== 'admin') {
        holder = null;
        return true;
      }
      return false;
    },
    /** Does this person's key reach the program now? `person` is { id, role }. Returns { ok, changed, holder, why }. */
    allow(person, now = Date.now()) {
      const before = live(now);
      if (person.role !== 'admin') {
        if (!everyone) return { ok: false, changed: false, holder: before, why: 'view' };
        if (before !== null && before !== person.id) return { ok: false, changed: false, holder: before, why: 'busy' };
      }
      holder = { id: person.id, role: person.role };
      last = now;
      return { ok: true, changed: before !== person.id, holder: person.id };
    },
    /** Who holds the keyboard now (null once they have been idle). */
    holder: (now = Date.now()) => live(now),
    /** True once, when a holder has gone idle (so the others can be told nobody is typing). */
    expire(now = Date.now()) {
      if (holder && live(now) === null) {
        holder = null;
        return true;
      }
      return false;
    },
    /** A person left; true when they held the keyboard. */
    forget(id) {
      if (holder && holder.id === id) {
        holder = null;
        return true;
      }
      return false;
    },
  };
}
