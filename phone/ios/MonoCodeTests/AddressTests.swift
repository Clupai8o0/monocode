import XCTest
@testable import MonoCode

nonisolated final class AddressTests: XCTestCase {
    @MainActor func testPlainHTTPStaysClose()
    {
        for host in ["127.0.0.1", "192.168.1.4", "10.0.2.2", "172.16.0.1", "172.31.255.255", "169.254.10.1",
                     "100.64.0.1", "100.127.255.254", "[::1]", "[fe80::1%en0]", "[fd00::12]", "[FEBF::1]",
                     "vivobook", "mac.local", "Mac.LOCAL.", "3dprinter", "0xyz"] {
            XCTAssertTrue(permitsPlainHTTP(host), host)
        }
    }

    @MainActor func testPlainHTTPToAPublicNumberIsRefused()
    {
        for host in ["8.8.8.8", "1.2.3.4", "172.15.0.1", "172.32.0.1", "192.169.1.1", "169.253.1.1",
                     "100.63.255.255", "100.128.0.1", "11.0.0.1", "0.0.0.0", "[2001:db8::1]", "[::]",
                     "[::ffff:8.8.8.8]", "[fec0::1]", "[fe80]", "[1::1]",
                     // A whole address written as one number.
                     "134744072", "134744072.", "0x08080808", "0X8080808", "010",
                     // A private address written so that another reader takes it for a public one.
                     "010.0.0.1", "10.01.0.1", "172.016.0.1", "0x0a.0.0.1", "10.1", "127.1", "192.168.001.1"] {
            XCTAssertFalse(permitsPlainHTTP(host), host)
        }
    }

    @MainActor func testPlainHTTPToAPublicNameIsRefused()
    {
        for host in ["example.com", "mac.local.example.com", "192.168.1.1.example.com", "999.1.1.1"] {
            XCTAssertFalse(permitsPlainHTTP(host), host)
        }
    }
}
