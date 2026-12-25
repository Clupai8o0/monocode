import MonoCore

enum DisplayNames {
    nonisolated static func sessionTitle(_ title: String, harness: String) -> String
    {
        ModelDisplayKt.sessionDisplayTitle(title: title, harness: harness)
    }

    static func modelName(model: any PhoneModel, projectId: String, harness: String, modelId: String?) -> String
    {
        model.modelDisplayName(projectId: projectId, harness: harness, modelId: modelId)
    }

    static func agent(_ harness: String) -> String
    {
        NewSessionKt.HARNESS_LABELS[harness] ?? harness
    }
}
