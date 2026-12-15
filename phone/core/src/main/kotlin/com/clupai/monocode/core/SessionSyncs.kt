package com.clupai.monocode.core

/**
 * Port of `applySessionSync` in protocol.ts.
 * - Snapshot: returns its value.
 * - Unchanged: needs `known.revision == sync.revision`, returns `known`.
 * - Delta: needs `known.revision == sync.base`; blocks = `blockIds` mapped through (known blocks overlaid with
 *   `sync.blocks`, by id); everything else comes from `sync.value`.
 * Throws [SyncBaseMismatch] when `known` is null (for Unchanged/Delta), the base doesn't match, or a block id is
 * missing. The caller then asks for a snapshot.
 */
fun applySync(known: HostSession?, sync: SessionSync): HostSession = TODO()
