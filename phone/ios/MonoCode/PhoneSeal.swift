import CryptoKit
import Foundation
import MonoCore

/// The two CryptoKit functions the shared code needs and Kotlin can't call itself. Nil means "refused".
nonisolated final class PhoneSeal: AppleSeal {
    func agree(privateKey: Data, publicKey: Data) -> Data?
    {
        guard let own = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: privateKey),
              let peer = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey),
              let secret = try? own.sharedSecretFromKeyAgreement(with: peer) else {
            return nil
        }
        return secret.withUnsafeBytes { Data($0) }
    }

    func seal(key: Data, nonce: Data, plain: Data, associated: Data) -> Data?
    {
        guard key.count == 32, let nonce = try? ChaChaPoly.Nonce(data: nonce),
              let box = try? ChaChaPoly.seal(plain, using: SymmetricKey(data: key), nonce: nonce,
                                             authenticating: associated) else {
            return nil
        }
        // Joined with +, the first byte would not be at index 0, because both are slices.
        var sealed = Data(capacity: plain.count + 16)
        sealed.append(box.ciphertext)
        sealed.append(box.tag)
        return sealed
    }

    func open(key: Data, nonce: Data, sealed: Data, associated: Data) -> Data?
    {
        guard key.count == 32, sealed.count >= 16, let nonce = try? ChaChaPoly.Nonce(data: nonce),
              let box = try? ChaChaPoly.SealedBox(nonce: nonce, ciphertext: sealed.dropLast(16),
                                                  tag: sealed.suffix(16)) else {
            return nil
        }
        return try? ChaChaPoly.open(box, using: SymmetricKey(data: key), authenticating: associated)
    }
}
