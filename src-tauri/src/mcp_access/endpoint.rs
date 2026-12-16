//! The endpoint file can outlive its listener. Pin a per-launch public key
//! and authenticate the connection before sending credentials or arguments.
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use std::io::{Read, Write};
use std::net::SocketAddr;

pub(crate) const HELLO: &str = "mcp-verify ";
const INVALID: &str = "Could not authenticate MonoCode's MCP endpoint. Reopen MonoCode.";

pub(crate) fn identity(address: &str) -> Result<(Ed25519KeyPair, String), String> {
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
        .map_err(|_| "Could not create MCP endpoint key")?;
    let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
        .map_err(|_| "Could not load MCP endpoint key")?;
    let record = format!("{address}\n{}", STANDARD.encode(key.public_key().as_ref()));
    Ok((key, record))
}

pub(super) fn parse(record: &str) -> Result<(SocketAddr, Vec<u8>), String> {
    let mut lines = record.lines();
    let address: SocketAddr = lines
        .next()
        .unwrap_or_default()
        .trim()
        .parse()
        .map_err(|_| "Invalid MonoCode MCP endpoint")?;
    if !address.ip().is_loopback() {
        return Err("MonoCode MCP endpoint must be a loopback address".into());
    }
    let key = STANDARD
        .decode(lines.next().ok_or(INVALID)?)
        .map_err(|_| INVALID)?;
    if key.len() != 32 {
        return Err(INVALID.into());
    }
    Ok((address, key))
}

// Bind the signature to the caller's socket too, so a second connection
// cannot relay the challenge to a live MonoCode instance.
pub(crate) fn proof(
    key: &Ed25519KeyPair,
    peer: SocketAddr,
    hello: &str,
) -> ring::signature::Signature {
    key.sign(format!("{peer} {hello}").as_bytes())
}

pub(super) fn authenticate(
    stream: &mut (impl Read + Write),
    local: SocketAddr,
    key: &[u8],
) -> Result<(), String> {
    let hello = format!("{HELLO}{}\n", uuid::Uuid::new_v4());
    stream.write_all(hello.as_bytes()).map_err(|_| INVALID)?;
    let mut signature = [0; 64];
    stream.read_exact(&mut signature).map_err(|_| INVALID)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(format!("{local} {hello}").as_bytes(), &signature)
        .map_err(|_| INVALID.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn stale_or_replaced_listener_cannot_authenticate() {
        use std::io::{BufRead, BufReader};
        use std::os::unix::net::UnixStream;

        let address = "127.0.0.1:1234";
        assert!(parse(address).is_err());
        let (key, record) = identity(address).unwrap();
        let (peer, public) = parse(&record).unwrap();
        let (other, _) = identity(address).unwrap();
        for (signer, port, replay, valid) in [
            (&key, 1234, false, true),
            (&other, 1234, false, false),
            (&key, 1235, false, false),
            (&key, 1234, true, false),
        ] {
            let (mut client, mut server) = UnixStream::pair().unwrap();
            std::thread::scope(|scope| {
                scope.spawn(move || {
                    let mut hello = String::new();
                    BufReader::new(&server).read_line(&mut hello).unwrap();
                    assert!(hello.starts_with(HELLO));
                    assert!(uuid::Uuid::parse_str(hello[HELLO.len()..].trim()).is_ok());
                    if replay {
                        hello = format!("{HELLO}{}\n", uuid::Uuid::new_v4());
                    }
                    let signature = proof(signer, SocketAddr::new(peer.ip(), port), &hello);
                    server.write_all(signature.as_ref()).unwrap();
                });
                assert_eq!(authenticate(&mut client, peer, &public).is_ok(), valid);
                drop(client);
            });
        }
    }
}
