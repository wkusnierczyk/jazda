import { describe, expect, it } from "vitest";
import { at, children, readXml, readXmlStream, textAt, XmlError } from "../src/xml";

function stream(text: string, chunk = 7): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
}

const sample = `<?xml version="1.0"?>
<ojp:OJP xmlns:ojp="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri">
  <siri:Name>Mühlegg &amp; Ried &#x2192; <![CDATA[<Bergdorf>]]></siri:Name>
  <ojp:Leg><ojp:Id>1</ojp:Id></ojp:Leg>
  <ojp:Leg><ojp:Id>2</ojp:Id><ojp:LegTrack><ojp:Id>skipped</ojp:Id></ojp:LegTrack></ojp:Leg>
  <Empty/>
</ojp:OJP>`;

describe("the XML reader", () => {
  it("keeps local names, text, entities and CDATA", () => {
    const root = readXml(sample);
    expect(root.name).toBe("OJP");
    expect(textAt(root, "Name")).toBe("Mühlegg & Ried → <Bergdorf>");
    expect(children(root, "Leg").map((leg) => textAt(leg, "Id"))).toEqual(["1", "2"]);
    expect(at(root, "Empty")?.children).toEqual([]);
  });

  it("leaves out the subtrees it is told to skip", () => {
    const root = readXml(sample, { skip: new Set(["LegTrack"]) });
    expect(children(root, "Leg")[1]?.children.map((c) => c.name)).toEqual(["Id"]);
  });

  it("reads a stream in chunks that split characters", async () => {
    const root = await readXmlStream(stream(sample, 3), 10_000);
    expect(textAt(root, "Name")).toBe("Mühlegg & Ried → <Bergdorf>");
  });

  it("refuses a stream past its size", async () => {
    await expect(readXmlStream(stream(sample), 100)).rejects.toThrow(XmlError);
  });

  it.each([
    ["malformed", "<a><b></a>"],
    ["empty", ""],
    ["a DTD's entity", '<!DOCTYPE a [<!ENTITY e "boom">]><a>&e;</a>'],
    ["an external entity", '<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>'],
  ])("refuses %s XML", (_what, text) => {
    expect(() => readXml(text)).toThrow(XmlError);
  });

  it("refuses bytes that are not UTF-8", async () => {
    const bad = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0x3c, 0x61, 0x3e, 0xff, 0x3c, 0x2f, 0x61, 0x3e]));
        controller.close();
      },
    });
    await expect(readXmlStream(bad, 100)).rejects.toThrow(XmlError);
  });
});
