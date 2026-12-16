package com.clupai.monocode.core

import kotlinx.serialization.Serializable

/**
 * Harness ids the phone knows, in the order the New session picker shows them. Sent to `environment.describe` as
 * `supportedProviders`, or the host lists only codex and claude (older clients validated against those two).
 */
val PHONE_HARNESSES: List<String> = listOf("claude", "codex", "cursor", "grok", "opencode", "antigravity")

/** Display names for harness ids; an id missing here shows as itself. */
val HARNESS_LABELS: Map<String, String> = mapOf(
    "claude" to "Claude",
    "codex" to "Codex",
    "cursor" to "Cursor",
    "grok" to "Grok",
    "opencode" to "OpenCode",
    "antigravity" to "Antigravity",
)

/** The host's permission modes, safest first. The default is the first. */
val RUNTIME_MODES: List<String> = listOf("supervised", "auto-accept-edits", "auto", "full-access")

val RUNTIME_MODE_LABELS: Map<String, String> = mapOf(
    "supervised" to "Supervised",
    "auto-accept-edits" to "Auto-accept edits",
    "auto" to "Auto",
    "full-access" to "Full access",
)

/**
 * What the New session sheet has picked. [model] is a [HostModel.id]; [modelSettings] holds a value for every setting
 * of that model (defaults filled in), keyed by [ModelSetting.id].
 */
@Serializable
data class NewSessionPick(
    val harness: String,
    val model: String,
    val modelSettings: Map<String, String> = emptyMap(),
    val runtimeMode: String = "supervised",
)

/** Pure rules for the New session sheet. No IO. */
object NewSessionPicker
{
    /**
     * Harnesses to offer: those in [providers] (the host's list) that have at least one model in [catalog].
     * Ids in [PHONE_HARNESSES] come first in that order, then any other ids in [providers] order.
     */
    fun harnesses(providers: List<String>, catalog: ModelCatalog): List<String> = TODO()

    /**
     * The sheet's first pick, or null when [harnesses] is empty.
     * - [last] is reused when its harness is offered and its model is in that harness's list. Its runtimeMode is kept
     *   when it is in [RUNTIME_MODES], else "supervised". Its setting values are kept only where the model still has
     *   that setting id and (for a select or toggle with options) still offers that value; others get the default.
     * - Otherwise: the first offered harness, its first model, every setting at its default, "supervised".
     */
    fun initial(providers: List<String>, catalog: ModelCatalog, last: NewSessionPick?): NewSessionPick? = TODO()

    /**
     * Switch to [harness]'s first model. The runtimeMode is kept. The reasoning value carries over when the new model's
     * [effortSetting] offers the same value (setting ids may differ, e.g. Codex `reasoningEffort` vs Claude `effort`);
     * every other setting gets the new model's default. Unknown harness or empty list: returns [pick] unchanged.
     */
    fun withHarness(pick: NewSessionPick, harness: String, catalog: ModelCatalog): NewSessionPick = TODO()

    /**
     * Switch to [modelId] within the pick's harness. Settings whose id the new model also has keep their value when it
     * is still offered; the reasoning value carries over as in [withHarness]; the rest get defaults.
     * Unknown model: returns [pick] unchanged.
     */
    fun withModel(pick: NewSessionPick, modelId: String, catalog: ModelCatalog): NewSessionPick = TODO()

    /** Sets one setting value. Unchanged when the model lacks that setting or the value isn't one of its options. */
    fun withSetting(pick: NewSessionPick, settingId: String, value: String, catalog: ModelCatalog): NewSessionPick = TODO()

    /** Sets the permission mode. Unchanged when [mode] isn't in [RUNTIME_MODES]. */
    fun withRuntimeMode(pick: NewSessionPick, mode: String): NewSessionPick = TODO()

    /** The model's reasoning setting: the first "select" setting with id effort, reasoningEffort or reasoning (case
     * insensitive), else the first "select" whose label is Reasoning or Effort (case insensitive), else null. */
    fun effortSetting(model: HostModel): ModelSetting? = TODO()

    /** The pick's model in [catalog], or null. */
    fun model(pick: NewSessionPick, catalog: ModelCatalog): HostModel? = TODO()
}
