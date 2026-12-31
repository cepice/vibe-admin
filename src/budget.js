import { PublicError } from "./auth.js";

// Pět míst zůstává mj. na obnovu klíčů Access. Každý pokus se počítá předem.
// Volání vazby AI započítáváme konzervativně také do tohoto místního limitu.
export function requestBudget(send = fetch) {
  let used = 0;
  const max = 45;
  function requireRoom(count = 1) {
    if (used + count > max) throw new PublicError("Blížíme se limitu požadavků. Rozdělte úpravu na menší části.", 429);
  }
  function take() {
    requireRoom();
    used++;
  }
  return {
    take, requireRoom,
    get remaining() { return max - used; },
    async fetch(input, init = {}) {
      let url = input;
      for (let hop = 0; hop <= 4; hop++) {
        take();
        const response = await send(url, { ...init, redirect:"manual" });
        if (![301,302,303,307,308].includes(response.status)) return response;
        if (!init.redirect || init.redirect === "manual") return response;
        await response.body?.cancel();
        // Pouze kontrola živého webu smí pokračovat bez hlaviček a těla.
        if (init.redirect !== "follow" || init.headers || init.body || init.method) break;
        const location = response.headers.get("location");
        if (!location) break;
        const target = new URL(location,url);
        if (target.protocol !== "https:" || target.username || target.password) break;
        url = target.href;
      }
      throw new PublicError("Přesměrování webu se nepodařilo bezpečně dokončit.");
    },
  };
}
