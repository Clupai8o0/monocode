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
fun applySync(known: HostSession?, sync: SessionSync): HostSession
{
    return when (sync) {
        is SessionSync.Snapshot -> sync.value
        is SessionSync.Unchanged -> {
            if (known == null || known.revision != sync.revision) {
                throw SyncBaseMismatch("Unchanged sync needs revision ${sync.revision}, got ${known?.revision}")
            }
            known
        }
        is SessionSync.Delta -> {
            if (known == null || known.revision != sync.base) {
                throw SyncBaseMismatch("Delta needs revision ${sync.base}, got ${known?.revision}")
            }
            val blocks = known.blocks.associateBy { it.id }.toMutableMap()
            sync.blocks.forEach { blocks[it.id] = it }
            sync.value.copy(blocks = sync.blockIds.map { id ->
                blocks[id] ?: throw SyncBaseMismatch("Delta refers to missing block $id")
            })
        }
    }
}
