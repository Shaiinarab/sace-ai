// zceaai — the transparency ledger. In-memory by default; hosts can supply a
// persistent sink. The contract is "the request happened and what it was allowed
// to do", written before any provider is dialled.

import type { LedgerEntry, LedgerPort } from "./types.ts";

export class MemoryLedger implements LedgerPort {
  private entries: LedgerEntry[];
  private sink: ((e: LedgerEntry) => void) | undefined;

  constructor(sink?: (e: LedgerEntry) => void) {
    this.entries = [];
    this.sink = sink;
  }

  log(entry: LedgerEntry): void {
    this.entries.push(entry);
    this.sink?.(entry);
  }

  all(): readonly LedgerEntry[] {
    return this.entries;
  }
}

export function consoleSink(entry: LedgerEntry): void {
  console.log("[ledger]", JSON.stringify(entry));
}