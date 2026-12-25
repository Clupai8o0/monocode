import Foundation
import XCTest
@testable import MonoCode

/// The published examples: RFC 7748 section 6.1 and RFC 8439 section 2.8.2.
nonisolated final class PhoneSealTests: XCTestCase {
    private let phoneSeal = PhoneSeal()

    private func bytes(_ hex: String) -> Data
    {
        var data = Data()
        var rest = Substring(hex)
        while !rest.isEmpty {
            data.append(UInt8(rest.prefix(2), radix: 16)!)
            rest = rest.dropFirst(2)
        }
        return data
    }

    func testAgreesLikeTheStandard()
    {
        let own = bytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        let peer = bytes("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f")
        let base = bytes("09" + String(repeating: "00", count: 31))
        XCTAssertEqual(phoneSeal.agree(privateKey: own, publicKey: base), bytes("8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a"))
        XCTAssertEqual(phoneSeal.agree(privateKey: own, publicKey: peer), bytes("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742"))
    }

    func testRefusesBadKeys()
    {
        let own = bytes("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a")
        XCTAssertNil(phoneSeal.agree(privateKey: own, publicKey: Data(count: 32)))
        XCTAssertNil(phoneSeal.agree(privateKey: own, publicKey: Data(count: 31)))
        XCTAssertNil(phoneSeal.seal(key: Data(count: 16), nonce: Data(count: 12), plain: Data(), associated: Data()))
        XCTAssertNil(phoneSeal.open(key: Data(count: 32), nonce: Data(count: 12), sealed: Data(count: 15), associated: Data()))
    }

    func testSealsLikeTheStandard()
    {
        let key = Data(0x80...0x9f)
        let nonce = bytes("070000004041424344454647")
        let associated = bytes("50515253c0c1c2c3c4c5c6c7")
        let plain = Data(("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, "
            + "sunscreen would be it.").utf8)
        let sealed = phoneSeal.seal(key: key, nonce: nonce, plain: plain, associated: associated)!
        XCTAssertEqual(sealed.count, plain.count + 16)
        XCTAssertEqual(sealed.prefix(16), bytes("d31a8d34648e60db7b86afbc53ef7ec2"))
        XCTAssertEqual(sealed.suffix(16), bytes("1ae10b594f09e26a7e902ecbd0600691"))
        XCTAssertEqual(phoneSeal.open(key: key, nonce: nonce, sealed: sealed, associated: associated), plain)
        for index in [0, plain.count, sealed.count - 1] {
            var changed = sealed
            changed[index] ^= 1
            XCTAssertNil(phoneSeal.open(key: key, nonce: nonce, sealed: changed, associated: associated))
        }
        XCTAssertNil(phoneSeal.open(key: key, nonce: nonce, sealed: sealed, associated: Data()))
    }
}
