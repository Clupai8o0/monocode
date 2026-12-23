package com.clupai.monocode.core

import org.junit.Assert.*
import org.junit.Test

class NewSessionPickerTest
{
    private val codexFake = HostModel(
        id = "codex:fake-codex",
        harness = "codex",
        name = "Fake Codex",
        nativeId = "fake-codex",
        settings = listOf(
            ModelSetting(
                id = "reasoningEffort",
                label = "Reasoning",
                kind = "select",
                value = "medium",
                options = listOf(
                    SettingChoice("low", "Low"),
                    SettingChoice("medium", "Medium"),
                    SettingChoice("high", "High"),
                ),
            ),
        ),
    )

    private val claudeFake = HostModel(
        id = "claude:fake-claude",
        harness = "claude",
        name = "fake-claude",
        settings = listOf(
            ModelSetting(
                id = "effort",
                label = "Reasoning",
                kind = "select",
                value = "high",
                options = listOf(
                    SettingChoice("low", "Low"),
                    SettingChoice("medium", "Medium"),
                    SettingChoice("high", "High"),
                    SettingChoice("xhigh", "Extra High"),
                    SettingChoice("max", "Max"),
                ),
            ),
        ),
    )

    private val grokModel = HostModel(
        id = "grok:grok-4.7",
        harness = "grok",
        name = "Grok 4.7",
        settings = emptyList(),
        contextWindow = 200_000,
    )

    private val codexWithFast = codexFake.copy(
        settings = codexFake.settings + ModelSetting(
            id = "fast",
            label = "Fast",
            kind = "toggle",
            value = "false",
            options = listOf(SettingChoice("true", "On"), SettingChoice("false", "Off")),
        ),
    )

    private val liveCatalog = ModelCatalog(
        models = mapOf(
            "codex" to listOf(codexFake),
            "claude" to listOf(claudeFake),
            "grok" to listOf(grokModel),
        ),
        errors = mapOf("cursor" to "cursor-agent not found"),
    )

    private val providers = listOf("codex", "claude", "grok", "cursor")

    @Test fun harnessOrderAndFiltering()
    {
        assertEquals(listOf("claude", "codex", "grok"), NewSessionPicker.harnesses(providers, liveCatalog))
        val hostOnly = listOf("codex", "custom", "claude")
        val catalog = ModelCatalog(
            models = mapOf("codex" to listOf(codexFake), "claude" to listOf(claudeFake), "custom" to listOf(
                HostModel("custom:m1", "custom"),
            )),
        )
        assertEquals(listOf("claude", "codex", "custom"), NewSessionPicker.harnesses(hostOnly, catalog))
        assertEquals(emptyList<String>(), NewSessionPicker.harnesses(listOf("cursor"), liveCatalog))
        assertEquals(emptyList<String>(), NewSessionPicker.harnesses(providers, ModelCatalog(errors = liveCatalog.errors)))
    }

    @Test fun initialReusesLastAndValidatesSettingsAndRuntime()
    {
        val last = NewSessionPick(
            harness = "claude",
            model = "claude:fake-claude",
            modelSettings = mapOf("effort" to "low"),
            runtimeMode = "auto",
        )
        val pick = NewSessionPicker.initial(providers, liveCatalog, last)!!
        assertEquals(last.harness, pick.harness)
        assertEquals(last.model, pick.model)
        assertEquals("low", pick.modelSettings["effort"])
        assertEquals("auto", pick.runtimeMode)

        val stale = last.copy(modelSettings = mapOf("effort" to "not-an-option"))
        val resetEffort = NewSessionPicker.initial(providers, liveCatalog, stale)!!
        assertEquals("high", resetEffort.modelSettings["effort"])

        val badMode = last.copy(runtimeMode = "yolo")
        assertEquals("supervised", NewSessionPicker.initial(providers, liveCatalog, badMode)!!.runtimeMode)
    }

    @Test fun initialFallsBackWhenModelGoneOrHarnessUnavailable()
    {
        val gone = NewSessionPick("claude", "claude:missing", runtimeMode = "supervised")
        val fallback = NewSessionPicker.initial(providers, liveCatalog, gone)!!
        assertEquals("claude", fallback.harness)
        assertEquals("claude:fake-claude", fallback.model)

        val wrongHarness = NewSessionPick("cursor", "cursor:x", runtimeMode = "supervised")
        assertEquals("claude", NewSessionPicker.initial(providers, liveCatalog, wrongHarness)!!.harness)

        assertNull(NewSessionPicker.initial(listOf("cursor"), liveCatalog, gone))
        assertNull(NewSessionPicker.initial(emptyList(), liveCatalog, null))
    }

    @Test fun initialFreshPickUsesFirstHarnessModelAndDefaults()
    {
        val pick = NewSessionPicker.initial(providers, liveCatalog, null)!!
        assertEquals("claude", pick.harness)
        assertEquals("claude:fake-claude", pick.model)
        assertEquals("high", pick.modelSettings["effort"])
        assertEquals("supervised", pick.runtimeMode)
    }

    @Test fun effortCarryOverAcrossHarnesses()
    {
        val claudePick = NewSessionPick(
            "claude",
            "claude:fake-claude",
            mapOf("effort" to "low"),
        )
        val codex = NewSessionPicker.withHarness(claudePick, "codex", liveCatalog)
        assertEquals("codex:fake-codex", codex.model)
        assertEquals("low", codex.modelSettings["reasoningEffort"])

        val xhigh = claudePick.copy(modelSettings = mapOf("effort" to "xhigh"))
        val codexDefault = NewSessionPicker.withHarness(xhigh, "codex", liveCatalog)
        assertEquals("medium", codexDefault.modelSettings["reasoningEffort"])
    }

    @Test fun withModelKeepsSharedSettingsAndEffort()
    {
        val catalog = liveCatalog.copy(
            models = liveCatalog.models + ("codex" to listOf(
                codexFake,
                codexFake.copy(id = "codex:other", settings = codexFake.settings),
            )),
        )
        val pick = NewSessionPick("codex", "codex:fake-codex", mapOf("reasoningEffort" to "high"))
        val other = NewSessionPicker.withModel(pick, "codex:other", catalog)
        assertEquals("high", other.modelSettings["reasoningEffort"])
        assertEquals(pick, NewSessionPicker.withModel(pick, "codex:missing", catalog))
    }

    @Test fun withHarnessAndRuntimeAndSettingGuards()
    {
        val pick = NewSessionPick("claude", "claude:fake-claude", mapOf("effort" to "medium"))
        assertEquals(pick, NewSessionPicker.withHarness(pick, "cursor", liveCatalog))
        assertEquals("supervised", NewSessionPicker.withRuntimeMode(pick, "nope").runtimeMode)
        assertEquals("auto", NewSessionPicker.withRuntimeMode(pick, "auto").runtimeMode)

        val catalog = liveCatalog.copy(models = liveCatalog.models + ("codex" to listOf(codexWithFast)))
        val codexPick = NewSessionPick("codex", "codex:fake-codex", mapOf("reasoningEffort" to "medium", "fast" to "false"))
        assertEquals(codexPick, NewSessionPicker.withSetting(codexPick, "fast", "maybe", catalog))
        val on = NewSessionPicker.withSetting(codexPick, "fast", "true", catalog)
        assertEquals("true", on.modelSettings["fast"])
        assertEquals(codexPick, NewSessionPicker.withSetting(codexPick, "missing", "true", catalog))
    }

    @Test fun effortSettingDetectionAndModelLookup()
    {
        assertEquals("effort", NewSessionPicker.effortSetting(claudeFake)!!.id)
        assertEquals("reasoningEffort", NewSessionPicker.effortSetting(codexFake)!!.id)

        val byLabel = HostModel(
            "x:1",
            "x",
            settings = listOf(ModelSetting("custom", label = "Effort", kind = "select", value = "a", options = listOf(SettingChoice("a")))),
        )
        assertEquals("custom", NewSessionPicker.effortSetting(byLabel)!!.id)

        val pick = NewSessionPick("grok", "grok:grok-4.7")
        assertEquals(grokModel, NewSessionPicker.model(pick, liveCatalog))
        assertNull(NewSessionPicker.model(pick.copy(model = "grok:nope"), liveCatalog))
        assertNull(NewSessionPicker.effortSetting(grokModel))
    }

    @Test fun harnessesFollowTheKnownOrderThenTheHostOrderAndRequireModels()
    {
        val hostOrder = listOf("second-custom", "antigravity", "opencode", "grok", "cursor", "codex", "first-custom", "claude", "empty", "missing")
        val catalog = ModelCatalog(models = hostOrder.filter { it != "missing" }.associateWith {
            if (it == "empty") { emptyList() } else { listOf(HostModel("$it:m", it)) }
        } + ("catalog-only" to listOf(HostModel("catalog-only:m", "catalog-only"))))
        assertEquals(
            listOf("claude", "codex", "cursor", "grok", "opencode", "antigravity", "second-custom", "first-custom"),
            NewSessionPicker.harnesses(hostOrder, catalog),
        )
    }

    @Test fun initialFillsMissingDefaultsAndDropsRemovedAndInvalidToggleSettings()
    {
        val catalog = liveCatalog.copy(models = liveCatalog.models + ("codex" to listOf(codexWithFast)))
        val last = NewSessionPick("codex", codexFake.id, mapOf("fast" to "maybe", "removed" to "old"), "full-access")
        assertEquals(
            NewSessionPick("codex", codexFake.id, mapOf("reasoningEffort" to "medium", "fast" to "false"), "full-access"),
            NewSessionPicker.initial(providers, catalog, last),
        )
        val valid = last.copy(modelSettings = mapOf("reasoningEffort" to "low", "fast" to "true"))
        assertEquals(valid, NewSessionPicker.initial(providers, catalog, valid))
    }

    @Test fun initialKeepsUnconstrainedValuesAndEveryValidRuntimeMode()
    {
        val settings = listOf(
            ModelSetting("select", kind = "select", value = "default"),
            ModelSetting("toggle", kind = "toggle", value = "false"),
            ModelSetting("text", kind = "text", value = "default", options = listOf(SettingChoice("default"))),
        )
        val catalog = ModelCatalog(models = mapOf("custom" to listOf(HostModel("custom:m", "custom", settings = settings))))
        for (mode in listOf("supervised", "auto-accept-edits", "auto", "full-access")) {
            val last = NewSessionPick("custom", "custom:m", settings.associate { it.id to "saved" }, mode)
            assertEquals(last, NewSessionPicker.initial(listOf("custom"), catalog, last))
        }
    }

    @Test fun initialFallbackResetsEverythingAndChoosesTheFirstModelOfTheFirstHarness()
    {
        val catalog = liveCatalog.copy(models = liveCatalog.models + ("claude" to listOf(claudeFake, claudeFake.copy(id = "claude:second"))))
        val last = NewSessionPick("codex", "codex:gone", mapOf("reasoningEffort" to "low"), "full-access")
        assertEquals(NewSessionPick("claude", claudeFake.id, mapOf("effort" to "high")), NewSessionPicker.initial(providers, catalog, last))
    }

    @Test fun withHarnessResetsNonReasoningSettingsAndKeepsTheRuntimeMode()
    {
        val claude = claudeFake.copy(settings = claudeFake.settings + codexWithFast.settings.last())
        val catalog = liveCatalog.copy(models = liveCatalog.models + mapOf(
            "claude" to listOf(claude),
            "codex" to listOf(codexWithFast, codexWithFast.copy(id = "codex:second")),
            "empty" to emptyList(),
        ))
        val pick = NewSessionPick("claude", claude.id, mapOf("effort" to "low", "fast" to "true", "removed" to "old"), "auto")
        assertEquals(
            NewSessionPick("codex", codexFake.id, mapOf("reasoningEffort" to "low", "fast" to "false"), "auto"),
            NewSessionPicker.withHarness(pick, "codex", catalog),
        )
        assertEquals(pick, NewSessionPicker.withHarness(pick, "empty", catalog))
        assertEquals(pick, NewSessionPicker.withHarness(pick, "unknown", catalog))
        assertEquals(NewSessionPick("grok", grokModel.id, runtimeMode = "auto"), NewSessionPicker.withHarness(pick, "grok", catalog))
    }

    @Test fun withModelValidatesSharedValuesFillsDefaultsAndDropsRemovedSettings()
    {
        val target = codexWithFast.copy(id = "codex:second", settings = codexWithFast.settings + ModelSetting("new", value = "default"))
        val catalog = liveCatalog.copy(models = liveCatalog.models + ("codex" to listOf(codexWithFast, target)))
        val pick = NewSessionPick("codex", codexFake.id, mapOf("reasoningEffort" to "high", "fast" to "true", "removed" to "old"), "full-access")
        assertEquals(
            NewSessionPick("codex", target.id, mapOf("reasoningEffort" to "high", "fast" to "true", "new" to "default"), "full-access"),
            NewSessionPicker.withModel(pick, target.id, catalog),
        )
        val stale = pick.copy(modelSettings = mapOf("reasoningEffort" to "xhigh", "fast" to "maybe"))
        assertEquals(
            mapOf("reasoningEffort" to "medium", "fast" to "false", "new" to "default"),
            NewSessionPicker.withModel(stale, target.id, catalog).modelSettings,
        )
        assertEquals(pick, NewSessionPicker.withModel(pick, claudeFake.id, catalog))
    }

    @Test fun withModelCarriesReasoningAcrossSettingIdsOnlyWhenOffered()
    {
        val target = claudeFake.copy(id = "claude:second", settings = codexFake.settings)
        val catalog = liveCatalog.copy(models = liveCatalog.models + ("claude" to listOf(claudeFake, target)))
        val pick = NewSessionPick("claude", claudeFake.id, mapOf("effort" to "low"), "auto-accept-edits")
        assertEquals(
            NewSessionPick("claude", target.id, mapOf("reasoningEffort" to "low"), "auto-accept-edits"),
            NewSessionPicker.withModel(pick, target.id, catalog),
        )
        assertEquals(
            mapOf("reasoningEffort" to "medium"),
            NewSessionPicker.withModel(pick.copy(modelSettings = mapOf("effort" to "xhigh")), target.id, catalog).modelSettings,
        )
    }

    @Test fun withSettingChangesOnlyAnOfferedValueOnTheCurrentModel()
    {
        val pick = NewSessionPick("claude", claudeFake.id, mapOf("effort" to "high"), "auto")
        assertEquals(pick.copy(modelSettings = mapOf("effort" to "low")), NewSessionPicker.withSetting(pick, "effort", "low", liveCatalog))
        assertEquals(pick, NewSessionPicker.withSetting(pick, "effort", "unknown", liveCatalog))
        val missing = pick.copy(model = "claude:gone")
        assertEquals(missing, NewSessionPicker.withSetting(missing, "effort", "low", liveCatalog))
    }

    @Test fun withSettingRefusesValuesWhenThereAreNoOptions()
    {
        for (kind in listOf("select", "toggle", "text")) {
            val model = codexFake.copy(settings = listOf(ModelSetting("setting", kind = kind, value = "default")))
            val catalog = ModelCatalog(models = mapOf("codex" to listOf(model)))
            val pick = NewSessionPick("codex", model.id, mapOf("setting" to "default"))
            assertEquals(pick, NewSessionPicker.withSetting(pick, "setting", "unknown", catalog))
        }
    }

    @Test fun reasoningCarryOverRequiresAnOfferedOption()
    {
        val target = codexFake.copy(settings = listOf(codexFake.settings.single().copy(options = emptyList())))
        val catalog = liveCatalog.copy(models = liveCatalog.models + ("codex" to listOf(target)))
        val pick = NewSessionPick("claude", claudeFake.id, mapOf("effort" to "low"))
        assertEquals(mapOf("reasoningEffort" to "medium"), NewSessionPicker.withHarness(pick, "codex", catalog).modelSettings)
    }

    @Test fun withModelOnlyKeepsSharedValuesWhenTheTargetOffersThem()
    {
        val pick = NewSessionPick("claude", claudeFake.id, mapOf("effort" to "low"))
        for (kind in listOf("select", "toggle", "text")) {
            val target = claudeFake.copy(id = "claude:second", settings = listOf(ModelSetting("effort", kind = kind, value = "medium")))
            val catalog = liveCatalog.copy(models = liveCatalog.models + ("claude" to listOf(claudeFake, target)))
            assertEquals(mapOf("effort" to "medium"), NewSessionPicker.withModel(pick, target.id, catalog).modelSettings)
            val restricted = target.copy(settings = listOf(target.settings.single().copy(options = listOf(SettingChoice("medium")))))
            val restrictedCatalog = catalog.copy(models = catalog.models + ("claude" to listOf(claudeFake, restricted)))
            assertEquals(mapOf("effort" to "medium"), NewSessionPicker.withModel(pick, target.id, restrictedCatalog).modelSettings)
        }
    }

    @Test fun runtimeModeAcceptsOnlyTheFourKnownModes()
    {
        val pick = NewSessionPick("codex", codexFake.id, runtimeMode = "auto")
        for (mode in listOf("supervised", "auto-accept-edits", "auto", "full-access")) {
            assertEquals(pick.copy(runtimeMode = mode), NewSessionPicker.withRuntimeMode(pick, mode))
        }
        assertEquals(pick, NewSessionPicker.withRuntimeMode(pick, "unknown"))
    }

    @Test fun effortSettingPrefersTheFirstMatchingSelectIdBeforeMatchingLabels()
    {
        for (id in listOf("EFFORT", "ReasoningEffort", "rEaSoNiNg")) {
            val labelMatch = ModelSetting("custom", "Reasoning")
            val toggle = ModelSetting("effort", kind = "toggle")
            val idMatch = ModelSetting(id, "Other")
            val model = codexFake.copy(settings = listOf(labelMatch, toggle, idMatch, ModelSetting("effort")))
            assertEquals(idMatch, NewSessionPicker.effortSetting(model))
        }
        for (label in listOf("rEaSoNiNg", "eFfOrT")) {
            val match = ModelSetting("custom", label)
            assertEquals(match, NewSessionPicker.effortSetting(codexFake.copy(settings = listOf(
                ModelSetting("effort", "Reasoning", kind = "toggle"), match, ModelSetting("second", "Effort"),
            ))))
        }
        assertNull(NewSessionPicker.effortSetting(codexFake.copy(settings = listOf(ModelSetting("fast", "Fast")))))
    }

    @Test fun modelLookupStaysWithinThePicksHarness()
    {
        assertNull(NewSessionPicker.model(NewSessionPick("claude", codexFake.id), liveCatalog))
        assertNull(NewSessionPicker.model(NewSessionPick("missing", codexFake.id), liveCatalog))
    }
}
