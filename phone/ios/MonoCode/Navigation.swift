import SwiftUI

extension View {
    func backBar(title: String, truncation: Text.TruncationMode = .tail) -> some View
    {
        modifier(BackBar(title: title, truncation: truncation))
    }
}

extension ToolbarContent {
    @ToolbarContentBuilder
    func plainBarItem() -> some ToolbarContent
    {
        if #available(iOS 26, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}

private struct BackBar: ViewModifier {
    @EnvironmentObject private var state: AppState
    let title: String
    let truncation: Text.TruncationMode

    func body(content: Content) -> some View
    {
        content
            .navigationBarBackButtonHidden()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        _ = state.model.back()
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.headline)
                            .foregroundStyle(Mono.text)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("←")
                    .accessibilityHint("Goes back")
                    .accessibilityInputLabels(["Back"])
                    .accessibilityIdentifier("back")
                }
                .plainBarItem()
                ToolbarItem(placement: .principal) {
                    Text(verbatim: title)
                        .font(.headline)
                        .foregroundStyle(Mono.text)
                        .lineLimit(1)
                        .truncationMode(truncation)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            .background(PopGesture())
    }
}

// A hidden system back button disables UIKit's edge swipe. Let UIKit handle its
// progress and cancellation; only NavigationStack's completed pop calls back().
struct PopGesture: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Controller
    {
        Controller()
    }

    func updateUIViewController(_ controller: Controller, context: Context)
    {
    }

    final class Controller: UIViewController, UIGestureRecognizerDelegate {
        override func viewDidAppear(_ animated: Bool)
        {
            super.viewDidAppear(animated)
            guard let navigationController, let pop = navigationController.interactivePopGestureRecognizer else {
                return
            }
            pop.delegate = self
            pop.isEnabled = navigationController.viewControllers.count > 1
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
