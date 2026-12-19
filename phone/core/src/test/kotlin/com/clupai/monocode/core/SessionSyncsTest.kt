package com.clupai.monocode.core

import org.junit.Assert.*
import org.junit.Test

class SessionSyncsTest
{
    @Test fun snapshotReplacesAnyKnownState()
    {
        val next = session(2)
        assertSame(next, applySync(null, SessionSync.Snapshot(next)))
        assertSame(next, applySync(session(), SessionSync.Snapshot(next)))
    }

    @Test fun unchangedRequiresMatchingKnownRevision()
    {
        val known = session()
        assertSame(known, applySync(known, SessionSync.Unchanged(1)))
        assertThrows(SyncBaseMismatch::class.java) { applySync(null, SessionSync.Unchanged(1)) }
        assertThrows(SyncBaseMismatch::class.java) { applySync(known, SessionSync.Unchanged(2)) }
    }

    @Test fun deltaOverlaysBlocksInAuthoritativeOrderAndReplacesMetadata()
    {
        val known = session(blocks = listOf(Block("a", "user", "old"), Block("b", "tool", "old"), Block("removed", "user")))
        val next = session(8).copy(meta = SessionMeta("s", title = "New"), runId = "new-run", status = "idle", updatedAt = 999)
        val changes = listOf(Block("b", "tool", "done"), Block("c", "assistant", "new"))
        val actual = applySync(known, SessionSync.Delta(1, next.copy(blocks = emptyList()), listOf("c", "a", "b"), changes))
        assertEquals(next.copy(blocks = listOf(changes[1], known.blocks[0], changes[0])), actual)
    }

    @Test fun deltaRejectsMissingKnownStateWrongBaseOrMissingBlocks()
    {
        val change = SessionSync.Delta(1, session(2, emptyList()), listOf("a"), emptyList())
        assertThrows(SyncBaseMismatch::class.java) { applySync(null, change) }
        assertThrows(SyncBaseMismatch::class.java) { applySync(session(3), change) }
        assertThrows(SyncBaseMismatch::class.java) { applySync(session(), change.copy(blockIds = listOf("missing"))) }
    }
}
