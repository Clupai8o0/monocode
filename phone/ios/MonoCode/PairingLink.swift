import Foundation
import Network

struct PairingLink: Identifiable {
    let id = UUID()
    let baseURL: String
    let address: String
    let token: String
    let name: String

    init?(_ url: URL)
    {
        guard url.scheme == "monocode", url.host == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else {
            return nil
        }
        func field(_ key: String) -> String
        {
            items.first { $0.name == key }?.value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        }

        var base = field("url")
        let token = field("token")
        guard token.wholeMatch(of: /[A-Za-z0-9_-]{43}/) != nil,
              let parts = URLComponents(string: base, encodingInvalidCharacters: false),
              let scheme = parts.scheme, scheme == "http" || scheme == "https",
              base.hasPrefix("\(scheme)://"),
              let host = parts.host, Self.validHost(host),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else {
            return nil
        }
        let authority = base.dropFirst(scheme.count + 3).prefix { $0 != "/" }
        guard authority.utf8.allSatisfy({ $0 < 128 }), !authority.contains("%") else {
            return nil
        }
        // URLComponents also reports nil for a numeric port that overflowed Int.
        if authority.contains(":"), !authority.hasSuffix("]") {
            guard let port = parts.port, (1...65535).contains(port) else {
                return nil
            }
        }
        while base.last == "/" {
            base.removeLast()
        }
        self.baseURL = base
        self.address = "\(scheme)://\(authority)"
        self.token = token
        let name = field("name")
        self.name = name.isEmpty ? "Phone" : name
    }

    // Foundation accepts host names (e.g. underscores) for which java.net.URI.host is null.
    private static func validHost(_ host: String) -> Bool
    {
        if host.first == "[", host.last == "]" {
            return IPv6Address(String(host.dropFirst().dropLast())) != nil
        }
        if IPv4Address(host) != nil {
            return true
        }
        let dns = host.last == "." ? host.dropLast() : host[...]
        let labels = dns.split(separator: ".", omittingEmptySubsequences: false)
        if labels.count > 1, labels.last?.first?.isLetter != true {
            return false
        }
        return labels.allSatisfy { $0.wholeMatch(of: /[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?/) != nil }
    }
}
