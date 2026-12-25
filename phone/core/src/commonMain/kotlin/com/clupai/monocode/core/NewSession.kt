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
    "pi" to "Pi",
    "omp" to "omp",
    "fx" to "fx",
    "hermes" to "Hermes",
    "devin" to "Devin",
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
    fun harnesses(providers: List<String>, catalog: ModelCatalog): List<String>
    {
        val offered = providers.filter { !(catalog.models[it].isNullOrEmpty()) }
        val phone = PHONE_HARNESSES.filter { it in offered }
        val rest = offered.filter { it !in PHONE_HARNESSES }
        return phone + rest
    }

    /**
     * The sheet's first pick, or null when [harnesses] is empty.
     * - [last] is reused when its harness is offered and its model is in that harness's list. Its runtimeMode is kept
     *   when it is in [RUNTIME_MODES], else "supervised". Its setting values are kept only where the model still has
     *   that setting id and (for a select or toggle with options) still offers that value; others get the default.
     * - Otherwise: the first offered harness, its first model, every setting at its default, "supervised".
     */
    fun initial(providers: List<String>, catalog: ModelCatalog, last: NewSessionPick?): NewSessionPick?
    {
        val offered = harnesses(providers, catalog)
        if (offered.isEmpty()) {
            return null
        }
        if (last != null && last.harness in offered) {
            val hostModel = findModel(catalog, last.harness, last.model)
            if (hostModel != null) {
                val runtimeMode = if (last.runtimeMode in RUNTIME_MODES) {
                    last.runtimeMode
                } else {
                    "supervised"
                }
                return NewSessionPick(
                    last.harness,
                    last.model,
                    mergeSettings(hostModel, last.modelSettings, effortFromPick = null, catalog, restoringLastPick = true),
                    runtimeMode,
                )
            }
        }
        return freshPick(offered.first(), catalog)
    }

    /**
     * Switch to [harness]'s first model. The runtimeMode is kept. The reasoning value carries over when the new model's
     * [effortSetting] offers the same value (setting ids may differ, e.g. Codex `reasoningEffort` vs Claude `effort`);
     * every other setting gets the new model's default. Unknown harness or empty list: returns [pick] unchanged.
     */
    fun withHarness(pick: NewSessionPick, harness: String, catalog: ModelCatalog): NewSessionPick
    {
        val models = catalog.models[harness]
        if (models.isNullOrEmpty()) {
            return pick
        }
        val hostModel = models.first()
        return pick.copy(
            harness = harness,
            model = hostModel.id,
            modelSettings = mergeSettings(hostModel, emptyMap(), effortFromPick = pick, catalog),
        )
    }

    /**
     * Switch to [modelId] within the pick's harness. Settings whose id the new model also has keep their value when it
     * is still offered; the reasoning value carries over as in [withHarness]; the rest get defaults.
     * Unknown model: returns [pick] unchanged.
     */
    fun withModel(pick: NewSessionPick, modelId: String, catalog: ModelCatalog): NewSessionPick
    {
        val hostModel = findModel(catalog, pick.harness, modelId) ?: return pick
        return pick.copy(
            model = modelId,
            modelSettings = mergeSettings(hostModel, pick.modelSettings, effortFromPick = pick, catalog),
        )
    }

    /** Sets one setting value. Unchanged when the model lacks that setting or the value isn't one of its options. */
    fun withSetting(pick: NewSessionPick, settingId: String, value: String, catalog: ModelCatalog): NewSessionPick
    {
        val hostModel = findModel(catalog, pick.harness, pick.model) ?: return pick
        val setting = hostModel.settings.find { it.id == settingId } ?: return pick
        if (setting.options.none { it.value == value }) {
            return pick
        }
        return pick.copy(modelSettings = pick.modelSettings + (settingId to value))
    }

    /** Sets the permission mode. Unchanged when [mode] isn't in [RUNTIME_MODES]. */
    fun withRuntimeMode(pick: NewSessionPick, mode: String): NewSessionPick
    {
        if (mode !in RUNTIME_MODES) {
            return pick
        }
        return pick.copy(runtimeMode = mode)
    }

    /** The model's reasoning setting: the first "select" setting with id effort, reasoningEffort or reasoning (case
     * insensitive), else the first "select" whose label is Reasoning or Effort (case insensitive), else null. */
    fun effortSetting(model: HostModel): ModelSetting?
    {
        val effortIds = setOf("effort", "reasoningeffort", "reasoning")
        model.settings.firstOrNull { it.kind == "select" && it.id.lowercase() in effortIds }?.let { return it }
        val effortLabels = setOf("reasoning", "effort")
        return model.settings.firstOrNull { it.kind == "select" && it.label.lowercase() in effortLabels }
    }

    /** The pick's model in [catalog], or null. */
    fun model(pick: NewSessionPick, catalog: ModelCatalog): HostModel?
    {
        return findModel(catalog, pick.harness, pick.model)
    }

    private fun freshPick(harness: String, catalog: ModelCatalog): NewSessionPick
    {
        val hostModel = catalog.models[harness]!!.first()
        return NewSessionPick(
            harness,
            hostModel.id,
            defaultSettings(hostModel),
            RUNTIME_MODES.first(),
        )
    }

    private fun findModel(catalog: ModelCatalog, harness: String, modelId: String): HostModel?
    {
        return catalog.models[harness]?.find { it.id == modelId }
    }

    private fun defaultSettings(model: HostModel): Map<String, String>
    {
        return model.settings.associate { it.id to it.value }
    }

    private fun canKeepValue(setting: ModelSetting, value: String, restoringLastPick: Boolean): Boolean
    {
        if (restoringLastPick && (setting.kind != "select" && setting.kind != "toggle" || setting.options.isEmpty())) {
            return true
        }
        return setting.options.any { it.value == value }
    }

    private fun effortValue(pick: NewSessionPick, catalog: ModelCatalog): String?
    {
        val hostModel = findModel(catalog, pick.harness, pick.model) ?: return null
        val effort = effortSetting(hostModel) ?: return null
        return pick.modelSettings[effort.id]
    }

    private fun mergeSettings(
        model: HostModel,
        previous: Map<String, String>,
        effortFromPick: NewSessionPick?,
        catalog: ModelCatalog,
        restoringLastPick: Boolean = false,
    ): Map<String, String>
    {
        val merged = defaultSettings(model).toMutableMap()
        for (setting in model.settings) {
            val candidate = previous[setting.id]
            if (candidate != null && canKeepValue(setting, candidate, restoringLastPick)) {
                merged[setting.id] = candidate
            }
        }
        if (effortFromPick != null) {
            val carried = effortValue(effortFromPick, catalog)
            if (carried != null) {
                val effort = effortSetting(model)
                if (effort != null && effort.options.any { it.value == carried }) {
                    merged[effort.id] = carried
                }
            }
        }
        return merged
    }
}
