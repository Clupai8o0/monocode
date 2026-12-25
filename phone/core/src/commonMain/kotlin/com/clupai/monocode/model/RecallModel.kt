package com.clupai.monocode.model

import com.clupai.monocode.core.HostDescriptor
import com.clupai.monocode.core.Pairing
import com.clupai.monocode.core.learn.CardResult
import com.clupai.monocode.core.learn.LearnStore
import com.clupai.monocode.core.learn.ReviewItem
import com.clupai.monocode.core.learn.fold
import com.clupai.monocode.core.learn.outline
import com.clupai.monocode.core.learn.review
import kotlin.time.Clock
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.TimeZoneContext
import kotlinx.datetime.atStartOfDayIn
import kotlinx.datetime.plus
import kotlinx.datetime.toLocalDateTime

/** A renewed token or code can reach the same host. A matching display name alone proves nothing. */
internal fun sameRecallHost(old: Pairing?, host: HostDescriptor?, next: Pairing, described: HostDescriptor): Boolean =
    old != null && sameAddress(old, next) && described.environmentId.isNotBlank() &&
        host?.environmentId == described.environmentId

/** Many machines share one relay address, so there the machine's own key is what counts. */
internal fun sameAddress(old: Pairing, next: Pairing): Boolean =
    if (old.relay != null || next.relay != null) {
        old.relay?.machineKey == next.relay?.machineKey
    } else {
        old.baseUrl == next.baseUrl
    }

/** Per pairing. All work runs on the serial cache dispatcher, including publication of each disk snapshot. */
internal class RecallModel(
    private val dispatcher: CoroutineDispatcher,
    private val store: LearnStore,
    private val sync: suspend () -> Unit,
    private val notice: (String) -> Unit,
)
{
    val state = MutableStateFlow(RecallState())
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private var foreground = false
    private var visible = false
    private var wake: Job? = null
    private var debounce: Job? = null
    private var network: Job? = null
    private var syncAgain = false

    fun close() = scope.cancel()

    suspend fun needsDiscardConfirmation(renew: Boolean): Boolean
    {
        // Even renewal closes this model. Wait behind accepted answers before deciding whether to ask.
        val pending = hasPendingAnswers()
        return pending && !renew
    }

    suspend fun hasPendingAnswers(): Boolean = withContext(dispatcher) {
        runCatching { store.hasAnswersToDiscard() }.getOrDefault(true)
    }

    /** Warm the cache from Projects and retry answers saved just before the app closed. */
    fun resume()
    {
        scope.launch {
            foreground = true
            load()
            if (state.value.pending > 0) {
                syncNow()
            }
        }
    }

    fun open()
    {
        scope.launch {
            foreground = true
            visible = true
            load()
            syncNow()
        }
    }

    /** Back leaves the debounced upload running. Only backgrounding stops the network. */
    fun hide()
    {
        scope.launch {
            visible = false
            wake?.cancel()
        }
    }

    fun pause()
    {
        scope.launch {
            foreground = false
            visible = false
            wake?.cancel()
            debounce?.cancel()
            network?.cancel()
            network = null
            state.value = state.value.copy(refreshing = false)
        }
    }

    fun refresh()
    {
        scope.launch {
            if (foreground) {
                state.value = state.value.copy(refreshing = true)
                syncNow()
            }
        }
    }

    fun answer(item: ReviewItem, result: CardResult)
    {
        scope.launch {
            if (state.value.queue?.items?.firstOrNull() != item) {
                return@launch
            }
            try {
                store.answer(item.pack, item.card.id, result)
            } catch (_: Exception) {
                notice("Couldn't save that answer. Try again.")
                return@launch
            }
            load()
            debounce?.cancel()
            debounce = scope.launch {
                delay(3_000)
                syncNow()
            }
        }
    }

    private fun load()
    {
        val instant = Clock.System.now()
        val now = instant.toEpochMilliseconds()
        val zone = TimeZoneContext.System.currentTimeZone()
        val queue = try {
            val snapshot = store.snapshot()
            val (review, courses) = snapshot.deck?.let { deck ->
                val progress = deck.fold(snapshot.events, now, zone)
                deck.review(progress, now, zone) to deck.outline(progress)
            } ?: (null to emptyList())
            state.value = state.value.copy(queue = review, pending = snapshot.outbox.size, courses = courses)
            review
        } catch (_: Exception) {
            notice("Couldn't read your saved answers.")
            return
        }
        wake?.cancel()
        if (visible && queue != null) {
            val tomorrow = instant.toLocalDateTime(zone).date.plus(1, DateTimeUnit.DAY)
                .atStartOfDayIn(zone).toEpochMilliseconds()
            wake = scope.launch {
                delay(minOf(queue.nextDue ?: tomorrow, tomorrow) - now)
                load()
            }
        }
    }

    private fun syncNow()
    {
        if (!foreground) {
            return
        }
        if (network?.isActive == true) {
            syncAgain = true
            return
        }
        network = scope.launch {
            do {
                syncAgain = false
                if (state.value.queue == null) {
                    state.value = state.value.copy(refreshing = true)
                }
                val offline = try {
                    sync()
                    false
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    true
                }
                ensureActive()
                load()
                state.value = state.value.copy(offline = offline, refreshing = syncAgain && state.value.refreshing)
            } while (syncAgain && foreground)
        }
    }
}
