// SwiftTerm has its own Color and Terminal, so SwiftUI stays out of this file.
import MonoCore
import SwiftTerm
import UIKit

func shellInput(_ data: ArraySlice<UInt8>) -> String
{
    if let text = String(validating: data, as: UTF8.self) { return text }

    // Only standalone C1 bytes are controls. The same bytes occur inside UTF-8 letters.
    var parser = UTF8.ForwardParser()
    var bytes = data.makeIterator()
    var at = data.startIndex
    var text = ""
    while at < data.endIndex {
        switch parser.parseScalar(from: &bytes) {
        case .valid(let scalar):
            text.unicodeScalars.append(UTF8.decode(scalar))
            at += scalar.count
        case .error(let length):
            let byte = data[at]
            if (0x80...0x9F).contains(byte) {
                text.append("\u{1B}")
                text.unicodeScalars.append(Unicode.Scalar(byte - 0x40))
            } else {
                text.append("\u{FFFD}")
            }
            at += length
        case .emptyInput: return text
        }
    }
    return text
}

/// Draws one terminal and sends what is typed in it.
final class ShellView: TerminalView, TerminalScreen, @preconcurrency TerminalViewDelegate {
    private let model: TerminalModel
    private let keys = ShellKeys()
    // What is drawn now was put out before this screen came.
    private var replaying = false
    private var told = (cols: 0, rows: 0)

    private static let paper = UIColor(red: 0.039, green: 0.039, blue: 0.043, alpha: 1)
    private static let ink = UIColor(red: 0.910, green: 0.933, blue: 0.949, alpha: 1)
    /// The same sixteen as the terminal on the desktop.
    private static let palette: [UInt32] = [
        0x1D2428, 0xF87171, 0x4ADE80, 0xFBBF24, 0x60A5FA, 0xC084FC, 0x22D3EE, 0xE8EEF2,
        0x64748B, 0xFCA5A5, 0x86EFAC, 0xFDE68A, 0x93C5FD, 0xD8B4FE, 0x67E8F9, 0xF8FAFC
    ]

    init(model: TerminalModel)
    {
        self.model = model
        super.init(frame: .zero, font: Self.letters(), options: TerminalOptions(scrollback: 5_000))
        installColors(Self.palette.map { hex in
            SwiftTerm.Color(red8: UInt16(hex >> 16), green8: UInt16(hex >> 8 & 0xFF), blue8: UInt16(hex & 0xFF))
        })
        nativeBackgroundColor = Self.paper
        nativeForegroundColor = Self.ink
        layer.backgroundColor = Self.paper.cgColor
        caretColor = Self.ink
        selectedTextBackgroundColor = UIColor(red: 0.353, green: 0.682, blue: 0.973, alpha: 0.4)
        keyboardAppearance = .dark
        keyboardDismissMode = .interactive
        bellStyle = .none
        // A drag scrolls. A program that listens to the mouse would get it instead.
        allowMouseReporting = false
        terminalDelegate = self
        accessibilityIdentifier = "terminal"
        accessibilityLabel = "Terminal"
        keys.press = { [weak self] key in self?.press(key) }
        inputAccessoryView = keys
        NotificationCenter.default.addObserver(self, selector: #selector(controlDone),
                                               name: .terminalViewControlModifierReset, object: self)
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: ShellView, _) in
            view.font = Self.letters()
            view.setNeedsLayout()
        }
        model.show(screen: self)
    }

    required init?(coder: NSCoder)
    {
        nil
    }

    private static func letters() -> UIFont
    {
        let size = UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 12)
        return .monospacedSystemFont(ofSize: min(size, 24), weight: .regular)
    }

    override func layoutSubviews()
    {
        super.layoutSubviews()
        guard window != nil, bounds.width > 0, bounds.height > 0 else { return }
        tell(cols: getTerminal().cols, rows: getTerminal().rows)
    }

    override func didMoveToWindow()
    {
        super.didMoveToWindow()
        if window != nil { _ = becomeFirstResponder() }
    }

    private func tell(cols: Int, rows: Int)
    {
        guard (cols, rows) != told else { return }
        told = (cols, rows)
        model.resize(cols: Int32(cols), rows: Int32(rows))
    }

    // MARK: - From the machine

    func write(text: String, old: Bool)
    {
        replaying = old
        feed(text: text)
        replaying = false
    }

    func clear()
    {
        getTerminal().resetToInitialState()
        // A program may have hidden the cursor, and a reset doesn't bring it back.
        feed(text: "\u{1B}[?25h")
        setNeedsDisplay()
    }

    // MARK: - To the machine

    /// What the terminal answers on its own, such as where the cursor is.
    override func send(source: Terminal, data: ArraySlice<UInt8>)
    {
        if !replaying { super.send(source: source, data: data) }
    }

    func send(source: TerminalView, data: ArraySlice<UInt8>)
    {
        model.type(text: shellInput(data))
    }

    private func press(_ key: ShellKeys.Key)
    {
        switch key {
        case .escape: send([0x1B])
        case .tab: send([0x09])
        case .control:
            controlModifier.toggle()
            keys.control = controlModifier
        case .up: arrow("A")
        case .down: arrow("B")
        case .right: arrow("C")
        case .left: arrow("D")
        }
    }

    private func arrow(_ letter: String)
    {
        if controlModifier {
            controlModifier = false
            send(txt: "\u{1B}[1;5\(letter)")
        } else {
            send(txt: (getTerminal().applicationCursor ? "\u{1B}O" : "\u{1B}[") + letter)
        }
    }

    @objc private func controlDone()
    {
        keys.control = false
    }

    // MARK: - TerminalViewDelegate

    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int)
    {
        tell(cols: newCols, rows: newRows)
    }

    func requestOpenLink(source: TerminalView, link: String, params: [String: String])
    {
        // The text of a link is whatever a program printed, so only web pages open.
        guard let address = URL(string: link), ["http", "https"].contains(address.scheme?.lowercased()) else { return }
        UIApplication.shared.open(address)
    }

    func bell(source: TerminalView)
    {
        if !replaying { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    }

    func setTerminalTitle(source: TerminalView, title: String)
    {
    }

    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?)
    {
    }

    func scrolled(source: TerminalView, position: Double)
    {
    }

    func rangeChanged(source: TerminalView, startY: Int, endY: Int)
    {
    }
}

/// The keys a phone's keyboard lacks, in a row above it.
final class ShellKeys: UIView {
    enum Key: CaseIterable {
        case escape, tab, control, up, down, left, right

        var repeats: Bool {
            switch self {
            case .up, .down, .left, .right: true
            case .escape, .tab, .control: false
            }
        }

        fileprivate var face: (text: String?, symbol: String?, name: String) {
            switch self {
            case .escape: ("esc", nil, "Escape")
            case .tab: ("tab", nil, "Tab")
            case .control: ("ctrl", nil, "Control")
            case .up: (nil, "arrow.up", "Up")
            case .down: (nil, "arrow.down", "Down")
            case .left: (nil, "arrow.left", "Left")
            case .right: (nil, "arrow.right", "Right")
            }
        }
    }

    var press: ((Key) -> Void)?
    var control = false {
        didSet {
            guard let button = buttons[.control] else { return }
            button.configuration = Self.look(.control, on: control)
            if control { button.accessibilityTraits.insert(.selected) } else { button.accessibilityTraits.remove(.selected) }
        }
    }
    private var buttons: [Key: UIButton] = [:]
    private var holding: Timer?

    init()
    {
        super.init(frame: CGRect(x: 0, y: 0, width: 320, height: 54))
        autoresizingMask = .flexibleHeight
        backgroundColor = UIColor(red: 0.110, green: 0.110, blue: 0.122, alpha: 1)
        let row = UIStackView()
        row.distribution = .fillEqually
        row.spacing = 6
        row.translatesAutoresizingMaskIntoConstraints = false
        for key in Key.allCases {
            let button = UIButton(configuration: Self.look(key, on: false))
            button.accessibilityLabel = key.face.name
            button.accessibilityIdentifier = "key-\(key.face.name.lowercased())"
            button.addAction(UIAction { [weak self] _ in self?.down(key) }, for: .touchDown)
            button.addAction(UIAction { [weak self] _ in self?.stop() },
                             for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
            buttons[key] = button
            row.addArrangedSubview(button)
        }
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            row.topAnchor.constraint(equalTo: topAnchor, constant: 5),
            row.heightAnchor.constraint(equalToConstant: 44),
            row.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor, constant: -5)
        ])
    }

    required init?(coder: NSCoder)
    {
        nil
    }

    // Its height comes from the row, plus the home bar when a real keyboard is connected.
    override var intrinsicContentSize: CGSize { .zero }

    override func willMove(toWindow window: UIWindow?)
    {
        super.willMove(toWindow: window)
        if window == nil { stop() }
    }

    private static func look(_ key: Key, on: Bool) -> UIButton.Configuration
    {
        var look = UIButton.Configuration.filled()
        look.baseBackgroundColor = on ? UIColor(red: 0.949, green: 0.949, blue: 0.957, alpha: 1)
            : UIColor(red: 0.227, green: 0.227, blue: 0.243, alpha: 1)
        look.baseForegroundColor = on ? UIColor(red: 0.063, green: 0.063, blue: 0.071, alpha: 1) : .white
        look.background.cornerRadius = 8
        look.contentInsets = .zero
        if let text = key.face.text {
            // The row has no room for larger letters. A long press on it reads them out with VoiceOver.
            look.attributedTitle = AttributedString(text, attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 16)]))
        }
        if let symbol = key.face.symbol {
            look.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium))
        }
        return look
    }

    private func down(_ key: Key)
    {
        UIDevice.current.playInputClick()
        press?(key)
        stop()
        guard key.repeats else { return }
        holding = .scheduledTimer(withTimeInterval: 0.4, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.holding = .scheduledTimer(withTimeInterval: 0.07, repeats: true) { _ in
                    MainActor.assumeIsolated { self?.press?(key) }
                }
            }
        }
    }

    private func stop()
    {
        holding?.invalidate()
        holding = nil
    }
}

extension ShellKeys: UIInputViewAudioFeedback {
    var enableInputClicksWhenVisible: Bool { true }
}
