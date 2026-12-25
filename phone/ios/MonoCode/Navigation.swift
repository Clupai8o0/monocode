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

// Hiding the system's bar makes UIKit refuse its own swipe back. Say yes for it, and let UIKit handle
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

    final class Controller: UIViewController {
        weak var state: AppState?
        private let edge = SwipeBack()
        private let page = SwipeBack()

        override func viewDidAppear(_ animated: Bool)
        {
            super.viewDidAppear(animated)
            guard let navigationController else {
                return
            }
            edge.take(navigationController.interactivePopGestureRecognizer, of: navigationController)
            // From iOS 26 the swipe may start anywhere on the page, with a recognizer of its own.
            if #available(iOS 26.0, *) {
                page.take(navigationController.interactiveContentPopGestureRecognizer, of: navigationController)
            }
            state?.appeared(depth: navigationController.viewControllers.count - 1)
        }
    }
}

/// Decides whether a swipe back may start. Everything else, such as giving way to sideways scrolling, stays with UIKit.
private final class SwipeBack: NSObject, UIGestureRecognizerDelegate {
    private weak var navigation: UINavigationController?
    // Read below by functions NSObject declares for any thread; UIKit only asks on the main one.
    nonisolated(unsafe) private weak var system: (any UIGestureRecognizerDelegate)?

    func take(_ swipe: UIGestureRecognizer?, of navigation: UINavigationController)
    {
        guard let swipe else {
            return
        }
        self.navigation = navigation
        if let other = swipe.delegate as? SwipeBack {
            system = other.system ?? system
        } else {
            system = swipe.delegate ?? system
        }
        swipe.delegate = self
        swipe.isEnabled = navigation.viewControllers.count > 1
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool
    {
        guard let navigation else {
            return false
        }
        return navigation.viewControllers.count > 1 && navigation.transitionCoordinator == nil
    }

    nonisolated override func responds(to selector: Selector!) -> Bool
    {
        // UIKit's private questions stay out: one of them is where it refuses the swipe.
        super.responds(to: selector)
            || (!NSStringFromSelector(selector).hasPrefix("_") && system?.responds(to: selector) == true)
    }

    nonisolated override func forwardingTarget(for selector: Selector!) -> Any?
    {
        system
    }
}
