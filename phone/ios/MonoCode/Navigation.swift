import SwiftUI

extension View {
    /// The bar of a page: back, its name, and what the page itself puts on the right.
    func pageBar<Trailing: View>(
        title: String,
        subtitle: String = "",
        running: Bool = false,
        depth: Int = 1,
        @ViewBuilder trailing: @escaping () -> Trailing = { EmptyView() }
    ) -> some View
    {
        modifier(PageBar(title: title, subtitle: subtitle, running: running, depth: depth, trailing: trailing))
    }
}

private struct PageBar<Trailing: View>: ViewModifier {
    @EnvironmentObject private var state: AppState
    let title: String
    let subtitle: String
    let running: Bool
    let depth: Int
    @ViewBuilder let trailing: () -> Trailing

    func body(content: Content) -> some View
    {
        content
            .safeAreaInset(edge: .top, spacing: 0) {
                HStack(spacing: 6) {
                    Button {
                        state.back(from: depth)
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 20, weight: .medium))
                            .foregroundStyle(Mono.text)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(ChatButtonStyle())
                    .accessibilityLabel("Back")
                    .accessibilityIdentifier("back")
                    if !title.isEmpty {
                        names
                    }
                    Spacer(minLength: 0)
                    trailing()
                }
                .padding(.horizontal, 8)
                .frame(minHeight: 52)
                .background(Mono.background)
            }
            .toolbarVisibility(.hidden, for: .navigationBar)
            .background(PopGesture())
    }

    private var names: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: title)
                .font(.headline)
                .foregroundStyle(Mono.text)
            if !subtitle.isEmpty {
                HStack(spacing: 6) {
                    if running { RunningDot(size: 7) }
                    Text(verbatim: subtitle)
                }
                .font(.footnote)
                .foregroundStyle(Mono.textMuted)
            }
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue([subtitle, running ? "Working" : ""].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isHeader)
    }
}

// A hidden system back button disables UIKit's edge swipe. Let UIKit handle its
// progress and cancellation; only NavigationStack's completed pop calls back().
struct PopGesture: UIViewControllerRepresentable {
    @EnvironmentObject private var state: AppState

    func makeUIViewController(context: Context) -> Controller
    {
        let controller = Controller()
        controller.state = state
        return controller
    }

    func updateUIViewController(_ controller: Controller, context: Context)
    {
    }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        weak var state: AppState?

        override func viewDidAppear(_ animated: Bool)
        {
            super.viewDidAppear(animated)
            guard let navigationController, let pop = navigationController.interactivePopGestureRecognizer else {
                return
            }
            pop.delegate = self
            pop.isEnabled = navigationController.viewControllers.count > 1
            state?.appeared(depth: navigationController.viewControllers.count - 1)
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool
        {
            guard let navigationController else {
                return false
            }
            return navigationController.viewControllers.count > 1 && navigationController.transitionCoordinator == nil
        }
    }
}
