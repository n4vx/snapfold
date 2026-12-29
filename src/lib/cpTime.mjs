// When a CoinPoker hand was played, from its header: "2026/01/02 20:00:00 CET".
//
// Plain JavaScript in src/lib because both sides need the same answer: the parser
// (server/coinPokerParser.mjs) for the hand, and historyFiles.ts for the day it is
// stored under. The Mac app writes GMT and the emailed file the player's own zone.

/** Hours ahead of UTC, for the zones that come as letters. An unknown one is read as UTC. */
const ZONES = {
  UTC: 0, GMT: 0, WET: 0, WEST: 1, BST: 1, IST: 5.5, CET: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3,
  EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, BRT: -3, JST: 9, AEST: 10, AEDT: 11,
}

/** @param {string} date @param {string} [zone] @returns {string} */
export function cpIso(date, zone) {
  const [y, mo, d, h, mi, s] = (date.match(/\d+/g) ?? []).map(Number)
  const off = /^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(zone ?? '')
  const ahead = off ? (off[1] === '-' ? -1 : 1) * (+off[2] + (+(off[3] ?? 0)) / 60) : ZONES[zone ?? ''] ?? 0
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s) - ahead * 3_600_000).toISOString()
}
