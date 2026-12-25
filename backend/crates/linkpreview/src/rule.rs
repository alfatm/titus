//! What the reader may ask: [`Rule`], and the one the install runs under, [`Rule::PUBLIC`].

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

/// The check every address passes before the reader connects to it: the port an address names and each IP address
/// a name resolves to (or the address written as a number). A value, so a test can admit its own loopback server
/// while the install runs under [`Rule::PUBLIC`].
#[derive(Clone, Copy, Debug)]
pub struct Rule {
    /// Whether the reader may connect to this IP address.
    pub ip: fn(IpAddr) -> bool,
    /// Whether the reader may connect to this port.
    pub port: fn(u16) -> bool,
}

impl Rule {
    /// The install's rule: public addresses only ([`is_public`]), on ports 80 and 443.
    pub const PUBLIC: Self = Self { ip: is_public, port: is_web_port };
}

/// Ports 80 and 443: the web's own.
pub fn is_web_port(port: u16) -> bool {
    port == 80 || port == 443
}

/// Whether `ip` is an address of the public internet. Refused: loopback, private, link-local, unique-local, shared
/// (`100.64.0.0/10`), multicast, documentation, benchmark, reserved and unspecified addresses, and any of these
/// wrapped in IPv6 — mapped (`::ffff:0:0/96`), 6to4 (`2002::/16`), NAT64 (`64:ff9b::/96`); Teredo, with the rest of
/// `2001::/23`, is refused whole, its wrapped address being scrambled. An IPv6 address outside global unicast
/// (`2000::/3`) is refused too: none of it is the public internet.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_v4(v4),
        IpAddr::V6(v6) => public_v6(v6),
    }
}

/// An IPv4 address outside every special-purpose block of the IANA registry that is not globally reachable.
fn public_v4(ip: Ipv4Addr) -> bool {
    /// The blocks, as address and prefix length.
    const REFUSED: [([u8; 4], u8); 15] = [
        // "This network", the unspecified address among it.
        ([0, 0, 0, 0], 8),
        // Private.
        ([10, 0, 0, 0], 8),
        // Shared address space (carrier-grade NAT).
        ([100, 64, 0, 0], 10),
        // Loopback.
        ([127, 0, 0, 0], 8),
        // Link-local.
        ([169, 254, 0, 0], 16),
        // Private.
        ([172, 16, 0, 0], 12),
        // IETF protocol assignments.
        ([192, 0, 0, 0], 24),
        // Documentation (TEST-NET-1).
        ([192, 0, 2, 0], 24),
        // The retired 6to4 relay anycast.
        ([192, 88, 99, 0], 24),
        // Private.
        ([192, 168, 0, 0], 16),
        // Benchmarking.
        ([198, 18, 0, 0], 15),
        // Documentation (TEST-NET-2).
        ([198, 51, 100, 0], 24),
        // Documentation (TEST-NET-3).
        ([203, 0, 113, 0], 24),
        // Multicast.
        ([224, 0, 0, 0], 4),
        // Reserved, the broadcast address among it.
        ([240, 0, 0, 0], 4),
    ];
    let bits = u32::from(ip);
    !REFUSED.iter().any(|(net, len)| within(bits, u32::from_be_bytes(*net), *len))
}

/// Whether the top `len` bits of `bits` are those of `net`.
fn within(bits: u32, net: u32, len: u8) -> bool {
    let mask = u32::MAX.checked_shl(32u32.saturating_sub(u32::from(len))).unwrap_or(0);
    bits & mask == net & mask
}

/// An IPv6 address of global unicast outside its special-purpose blocks, or one wrapping a public IPv4 address.
fn public_v6(ip: Ipv6Addr) -> bool {
    let bits = u128::from(ip);
    let wrapped = |net: u128, len: u8| within_v6(bits, net, len);
    // The low 32 bits, where a mapped or a NAT64 address carries its IPv4 one.
    let low = Ipv4Addr::from(u32::try_from(bits & u128::from(u32::MAX)).unwrap_or(0));
    if wrapped(0xffff_0000_0000, 96) || wrapped(0x0064_ff9b << 96, 96) {
        return public_v4(low);
    }
    if wrapped(0x2002 << 112, 16) {
        // 6to4 carries its IPv4 address in the 32 bits after its prefix.
        let carried = u32::try_from((bits >> 80) & u128::from(u32::MAX)).unwrap_or(0);
        return public_v4(Ipv4Addr::from(carried));
    }
    /// Inside global unicast, the blocks that are not the public internet.
    const REFUSED: [(u128, u8); 3] = [
        // IETF protocol assignments: Teredo, benchmarking, ORCHID and the rest.
        (0x2001 << 112, 23),
        // Documentation.
        (0x2001_0db8 << 96, 32),
        // Documentation.
        (0x3fff << 112, 20),
    ];
    wrapped(0x2000 << 112, 3) && !REFUSED.iter().any(|(net, len)| wrapped(*net, *len))
}

/// Whether the top `len` bits of `bits` are those of `net`.
fn within_v6(bits: u128, net: u128, len: u8) -> bool {
    let mask = u128::MAX.checked_shl(128u32.saturating_sub(u32::from(len))).unwrap_or(0);
    bits & mask == net & mask
}
