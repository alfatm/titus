//! The install's rule alone, over a table of addresses: each refused class beside a neighbour it admits.

use crate::rule::{Rule, is_public, is_web_port};
use erris::be;
use erris::prelude::*;
use std::net::IpAddr;

/// Each refused class with the address just past it, which is public. Catches a block dropped from the list, a
/// prefix length too wide (the neighbour refused) or too narrow (the class's last address admitted), and a wrapped
/// address read from the wrong bits.
const TABLE: [(&str, &str, &str); 30] = [
    ("this network", "0.255.255.255", "1.0.0.0"),
    ("unspecified", "0.0.0.0", "1.1.1.1"),
    ("private 10/8", "10.255.255.255", "11.0.0.0"),
    ("shared 100.64/10", "100.127.255.255", "100.128.0.0"),
    ("shared 100.64/10, its first", "100.64.0.0", "100.63.255.255"),
    ("loopback", "127.0.0.1", "128.0.0.0"),
    ("link-local", "169.254.169.254", "169.255.0.0"),
    ("private 172.16/12", "172.31.255.255", "172.32.0.0"),
    ("private 172.16/12, its first", "172.16.0.0", "172.15.255.255"),
    ("IETF protocol assignments", "192.0.0.255", "192.0.1.0"),
    ("documentation 192.0.2/24", "192.0.2.1", "192.0.3.0"),
    ("6to4 relay anycast", "192.88.99.1", "192.88.100.0"),
    ("private 192.168/16", "192.168.1.1", "192.169.0.0"),
    ("benchmark 198.18/15", "198.19.255.255", "198.20.0.0"),
    ("documentation 198.51.100/24", "198.51.100.7", "198.51.101.0"),
    ("documentation 203.0.113/24", "203.0.113.9", "203.0.114.0"),
    ("multicast", "224.0.0.1", "223.255.255.255"),
    ("reserved and broadcast", "255.255.255.255", "223.1.1.1"),
    ("IPv6 unspecified", "::", "2606:4700::1"),
    ("IPv6 loopback", "::1", "2606:4700::1111"),
    ("IPv4-mapped private", "::ffff:10.0.0.1", "::ffff:8.8.8.8"),
    ("NAT64 loopback", "64:ff9b::7f00:1", "64:ff9b::808:808"),
    ("6to4 private", "2002:c0a8:0101::1", "2002:0808:0808::1"),
    ("Teredo", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:200::1"),
    ("documentation 2001:db8::/32", "2001:db8::1", "2001:db9::1"),
    ("documentation 3fff::/20", "3fff:fff::1", "3fff:1000::1"),
    ("unique-local", "fd00::1", "2a00:1450::1"),
    ("link-local fe80::/10", "fe80::1", "2a03:2880::1"),
    ("multicast ff00::/8", "ff02::1", "2620:fe::fe"),
    ("outside global unicast", "4000::1", "3fff:ffff::1"),
];

/// Catches any class of [`TABLE`] admitted, or its neighbour refused.
#[test]
fn each_class_is_refused_and_its_neighbour_admitted() -> erris::Result<()> {
    for (class, refused, admitted) in TABLE {
        let refused: IpAddr = be::ok!(refused.parse::<IpAddr>(), "{class}: {refused} parses")?;
        let admitted: IpAddr = be::ok!(admitted.parse::<IpAddr>(), "{class}: {admitted} parses")?;
        be::sure!(!is_public(refused), "{class}: {refused} admitted")?;
        be::sure!(is_public(admitted), "{class}: neighbour {admitted} refused")?;
    }
    Ok(())
}

/// Catches a port rule that admits any port, or refuses one of the web's two.
#[test]
fn only_the_web_ports_are_admitted() -> erris::Result<()> {
    be::sure!(is_web_port(80) && is_web_port(443), "the web's ports admitted")?;
    for port in [0, 22, 81, 442, 444, 5432, 8080] {
        be::sure!(!is_web_port(port), "port {port} admitted")?;
    }
    let rule = Rule::PUBLIC;
    be::sure!((rule.port)(443) && !(rule.port)(8443), "the install's rule holds the web's ports")?;
    be::sure!(
        (rule.ip)(IpAddr::from([8, 8, 8, 8])) && !(rule.ip)(IpAddr::from([127, 0, 0, 1])),
        "and public addresses"
    )?;
    Ok(())
}
