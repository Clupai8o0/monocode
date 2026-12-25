enum EffortLevel {
    static func name(for value: String) -> String
    {
        value.lowercased() == "xhigh" ? "Extra high" : value.prefix(1).uppercased() + value.dropFirst()
    }
}
