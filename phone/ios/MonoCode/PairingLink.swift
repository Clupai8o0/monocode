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

}

/// Plain http is only for addresses that stay close: an IP address from a private range or the range private
/// networks between devices use (100.64 to 100.127), a name without a dot, or a `.local` name, as on Android.
func permitsPlainHTTP(_ host: String) -> Bool
{
    if host.first == "[", host.last == "]" {
        guard let address = IPv6Address(String(host.dropFirst().dropLast())) else {
            return false
        }
        return address.isLoopback || address.isLinkLocal || address.isUniqueLocal
    }
    if let address = IPv4Address(host) {
        let part = [UInt8](address.rawValue)
        // Only the plain way of writing it: "010.0.0.1" is ten here and eight to the one that connects.
        guard part.map(String.init).joined(separator: ".") == host else {
            return false
        }
        switch part[0] {
        case 10, 127: return true
        case 172: return (16...31).contains(part[1])
        case 192: return part[1] == 168
        case 169: return part[1] == 254
        case 100: return (64...127).contains(part[1])
        default: return false
        }
    }
    let dns = (host.last == "." ? String(host.dropLast()) : host).lowercased()
    // A bare number can be read as an address written another way, so it is no name.
    let digits = dns.hasPrefix("0x") ? dns.dropFirst(2) : Substring(dns)
    if digits.allSatisfy({ $0.isASCII && (dns.hasPrefix("0x") ? $0.isHexDigit : $0.isNumber) }) {
        return false
    }
    return !dns.contains(".") || dns.hasSuffix(".local")
}
