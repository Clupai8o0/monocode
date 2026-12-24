import SwiftUI

struct PhoneList<Item, Row: View, Empty: View, Header: View>: View {
    @EnvironmentObject private var state: AppState
    let items: [Item]?
    let id: KeyPath<Item, String>
    let identifier: String
    @ViewBuilder let row: (Item) -> Row
    @ViewBuilder let empty: () -> Empty
    @ViewBuilder let header: () -> Header

    init(
        items: [Item]?,
        id: KeyPath<Item, String>,
        identifier: String,
        @ViewBuilder row: @escaping (Item) -> Row,
        @ViewBuilder empty: @escaping () -> Empty,
        @ViewBuilder header: @escaping () -> Header = { EmptyView() }
    )
    {
        self.items = items
        self.id = id
        self.identifier = identifier
        self.row = row
        self.empty = empty
        self.header = header
    }

    var body: some View {
        List {
            Section {
                if let items {
                    ForEach(items, id: id) { item in
                        row(item)
                            .listRowInsets(EdgeInsets())
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                }
            } header: {
                header().listRowInsets(EdgeInsets())
            }
        }
        .listStyle(.plain)
        .listRowSpacing(4)
        .contentMargins(.horizontal, 8, for: .scrollContent)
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
