package com.clupai.monocode.core.learn

import com.clupai.monocode.core.HostClient
import com.clupai.monocode.core.SyncDocument
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.io.IOException

/** Run on the pairing's cache dispatcher. Serialize refreshes, but let offline answers proceed during IO. */
class LearnSync(private val host: HostClient, private val store: LearnStore)
{
    private val mutex = Mutex()

    @Throws(Exception::class)
    suspend fun sync()
    {
        mutex.withLock {
            host.syncGet("learn-deck").body?.let { body ->
                try {
                    store.saveDeck(body)
                } catch (_: IllegalArgumentException) {
                    // The phone can sync answers even if it can't decode the new deck.
                } catch (_: IOException) {
                    // The previous deck stays in place if the write fails.
                }
            }
            var remote = host.syncGet("learn-log")
            val pending = store.snapshot().outbox
            val sent = pending.mapTo(mutableSetOf()) { it.eventId }
            var merged = pending
            var attempts = 0
            while (true) {
                val log = LearnLog(remote.body)
                merged = mergeEvents(log.events, merged)
                if (log.events.mapTo(mutableSetOf()) { it.eventId }.containsAll(sent)) {
                    store.acknowledge(merged, sent)
                    return
                }
                // Even the last conflict can confirm receipt, but never issue a fourth write.
                check(attempts < 3) { "The learning log changed during every attempt" }
                attempts++
                val write = host.syncPut("learn-log", log.encode(merged), remote.rev)
                if (write.ok) {
                    store.acknowledge(merged, sent)
                    return
                }
                // A conflict carries the latest document and revision, so there is no extra GET.
                remote = SyncDocument(write.rev, write.body)
            }
        }
    }
}
