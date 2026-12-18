import { describe, expect, it } from "vitest";
import { addressBucket } from "../src/http";

// Addresses from the documentation ranges: 192.0.2.0/24 (RFC 5737) and
// 2001:db8::/32 (RFC 3849).
describe("addressBucket", () => {
  it("keeps an IPv4 address as it is", () => {
    expect(addressBucket("192.0.2.17")).toBe("192.0.2.17");
  });

  it("counts every IPv6 address of one /64 as one", () => {
    const bucket = addressBucket("2001:db8:12:34::1");
    expect(bucket).toBe("2001:db8:12:34::/64");
    expect(addressBucket("2001:0db8:0012:0034:ffff:eeee:dddd:cccc")).toBe(bucket);
    expect(addressBucket("2001:DB8:12:34:0:0:0:2")).toBe(bucket);
    expect(addressBucket("2001:db8:12:35::1")).not.toBe(bucket);
  });

  it("expands :: wherever it stands", () => {
    expect(addressBucket("::1")).toBe("0:0:0:0::/64");
    expect(addressBucket("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(addressBucket("2001:db8::7:1")).toBe("2001:db8:0:0::/64");
    expect(addressBucket("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });

  it("counts an IPv4-mapped address as its IPv4 address", () => {
    expect(addressBucket("::ffff:192.0.2.17")).toBe("192.0.2.17");
    expect(addressBucket("0:0:0:0:0:ffff:192.0.2.17")).toBe("192.0.2.17");
  });
});
