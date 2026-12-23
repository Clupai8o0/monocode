import SwiftUI

struct PhoneList<Item, Row: View, Empty: View>: View {
    @EnvironmentObject private var state: AppState
    let items: [Item]?
    let id: KeyPath<Item, String>
    let identifier: String
    @ViewBuilder let row: (Item) -> Row
    @ViewBuilder let empty: () -> Empty

    var body: some View {
        List(items ?? [], id: id) { item in
            row(item)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
        }
        .listStyle(.plain)
        .listRowSpacing(0)
        .contentMargins(.vertical, 4, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(Mono.background)
        .accessibilityIdentifier(identifier)
        .overlay {
            if let items {
                if items.isEmpty {
                    empty()
                        .font(.subheadline)
                        .lineSpacing(2)
                        .foregroundStyle(Mono.textMuted)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 16)
                }
            } else {
                ProgressView().tint(Mono.accent).frame(width: 24, height: 24)
            }
        }
        .refreshable { [state] in await state.refresh() }
    }
}
