import Foundation
import MonoCore
import Network

extension RealPhoneModel {
    func receive(_ url: URL)
    {
        guard url.scheme == "monocode", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return
        }
        func field(_ key: String) -> String?
        {
            parts.queryItems?.first { $0.name == key }?.value?.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        switch url.host {
        case "connect":
            dismissNotice()
            connectFromLink(version: field("v"), relay: field("r"), room: field("i"), machineKey: field("m"),
                            secret: field("s"), name: field("n"))
        case "pair":
            let base = field("url")
            if acceptsAddress(base) {
                pairFromLink(url: base, token: field("token"), name: field("name"))
            }
        default:
            return
        }
    }
}

extension PhoneModel {
    /// Text from a scanned code or the clipboard. It asks before it connects, like a tapped link.
    func receive(text: String)
    {
        let link = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: link), url.scheme == "monocode", url.host == "connect" || url.host == "pair" else {
            showNotice(message: "That isn't a MonoCode code.")
            return
        }
        (self as? RealPhoneModel)?.receive(url)
    }

    func acceptsAddress(_ base: String?) -> Bool
    {
        dismissNotice()
        if let base, let address = URLComponents(string: base), address.scheme == "http",
           let host = address.host, !permitsPlainHTTP(host) {
            showNotice(message: "This iPhone needs an https link.")
            return false
        }
        return true
    }

    private func permitsPlainHTTP(_ host: String) -> Bool
    {
        if host.first == "[", host.last == "]" {
            return IPv6Address(String(host.dropFirst().dropLast())) != nil
        }
        let dns = host.last == "." ? String(host.dropLast()) : host
        return IPv4Address(host) != nil || !dns.contains(".") || dns.lowercased().hasSuffix(".local")
    }
}
