// zceaai — the transparency ledger. In-memory by default; hosts can supply a
// persistent sink. The contract is "the request happened and what it was allowed
// to do", written before any provider is dialled.
//
// The buffer is bounded: a Worker isolate or a Node process lives for hours, and
// an unbounded array of every prompt ever seen is a memory leak that also turns
// the ledger endpoint into a full request-history dump.

import type { LedgerEntry, LedgerPort } from "./types.ts";

export const DEFAULT_LEDGER_CAPACITY = 200;

export class MemoryLedger implements LedgerPort {
  private entries: LedgerEntry[] = [];
  private sink: ((e: LedgerEntry) => void) | undefined;
  private capacity: number;

  constructor(sink?: (e: LedgerEntry) => void, capacity: number = DEFAULT_LEDGER_CAPACITY) {
    this.sink = sink;
    this.capacity = Math.max(1, capacity);
  }

  log(entry: LedgerEntry): void {
    this.entries.push(entry);
    // Drop from the front once over capacity: newest entries are the useful ones.
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
    this.sink?.(entry);
  }

  all(): readonly LedgerEntry[] {
    return this.entries;
  }

  size(): number {
    return this.entries.length;
  }
}

export function consoleSink(entry: LedgerEntry): void {
  console.log("[ledger]", JSON.stringify(entry));
}
