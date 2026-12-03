import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { connect } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlockedHostError, fetchPublic, isIpOrLocal, isPublicAddress, pinned, publicAddresses, trustedStartHost } from "./net.ts";
import { scan } from "./scan.ts";
import { scanFixture, testBrowser } from "../test/helpers.ts";

test("private, loopback, link-local and mapped addresses are not public", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe", "[::1]", "nonsense",
    "::127.0.0.1", "::a9fe:a9fe", "::ffff:0:7f00:1", "64:ff9b:1::a00:1", "2002:7f00:1::1", "fec0::1",
    "168.63.129.16", "::ffff:a83f:8110", "2001:0:4136:e378:8000:63bf:3fff:fdd2"]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "168.63.129.17", "2606:4700:4700::1111", "2001:db9::1", "::ffff:8.8.8.8"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("IP literals and localhost have no domain", () => {
  for (const host of ["127.0.0.1", "[::1]", "::1", "localhost", "app.localhost"]) assert.ok(isIpOrLocal(host), host);
  assert.ok(!isIpOrLocal("example.de"));
});

test("a host is resolved once, and every address must be public unless it is trusted", async () => {
  let calls = 0;
  const answers = [["8.8.8.8"], ["8.8.8.8", "10.0.0.1"], ["127.0.0.1"]];
  const resolve = async () => answers[calls++];
  assert.deepEqual(await publicAddresses("rebind.test", undefined, resolve), ["8.8.8.8"]);
  await assert.rejects(publicAddresses("rebind.test", undefined, resolve), BlockedHostError);
  assert.deepEqual(await publicAddresses("rebind.test", "rebind.test", resolve), ["127.0.0.1"]);
  assert.equal(calls, 3);
  await assert.rejects(publicAddresses("localhost"), BlockedHostError);
  await assert.rejects(publicAddresses("10.0.0.1"), BlockedHostError);
  assert.deepEqual(await publicAddresses("127.0.0.1", "127.0.0.1"), ["127.0.0.1"]);
  assert.deepEqual(await publicAddresses("8.8.8.8"), ["8.8.8.8"]);
});

test("only a local or private start host is trusted, so a public one cannot rebind to a private address", async () => {
  assert.equal(await trustedStartHost("localhost"), "localhost");
  assert.equal(await trustedStartHost("127.0.0.1"), "127.0.0.1");
  assert.equal(await trustedStartHost("intranet.test", async () => ["10.0.0.5"]), "intranet.test");
  assert.equal(await trustedStartHost("example.test", async () => ["8.8.8.8"]), undefined);
  assert.equal(await trustedStartHost("gone.test", async () => { throw new Error("ENOTFOUND"); }), undefined);
});

test("connections go to the checked addresses, the name is not resolved again", async () => {
  const server = createServer((_, res) => res.end("ok"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  try {
    // rebind.invalid has no DNS entry; reaching the server proves the pinned address was used.
    const socket = connect({ host: "rebind.invalid", port, lookup: pinned(["127.0.0.1"]) });
    await new Promise<void>((done, fail) => socket.once("connect", done).once("error", fail));
    socket.destroy();
  } finally {
    server.close();
  }
});

test("fetchPublic checks every redirect hop", async () => {
  const server = createServer((_, res) => {
    res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
    res.end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  try {
    // localhost may resolve to ::1 first; the server listens on 127.0.0.1 only, so every address is tried.
    const url = `http://localhost:${port}/`;
    assert.equal((await fetchPublic(url, {}, "localhost")).res.status, 302);
    await assert.rejects(fetchPublic(url, {}, "localhost", 5), BlockedHostError);
    await assert.rejects(fetchPublic(url, {}, undefined), BlockedHostError);
  } finally {
    server.close();
  }
});

test("legal links into private networks are not visited", async () => {
  const site = mkdtempSync(join(tmpdir(), "rechtzeitig-ssrf-"));
  writeFileSync(join(site, "index.html"), `<html lang="de"><footer><a href="http://169.254.169.254/impressum">Impressum</a><a href="http://localhost:1/datenschutz">Datenschutz</a></footer>`);
  const ctx = await scanFixture(site);
  assert.deepEqual(ctx.pages.map((p) => new URL(p.url).hostname), ["127.0.0.1"]);
});

test("the browser reaches private addresses only on the trusted host, also through redirects", async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/redirect") res.writeHead(302, { location: `http://localhost:${port}/leak-redirect` }).end();
    else res.writeHead(200, { "content-type": "text/html" }).end(`<html lang="de"><img src="http://localhost:${port}/leak-name"><img src="/redirect">`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const browser = await testBrowser();
  try {
    // Not offline: nothing aborts requests in the browser, only the proxy decides.
    await scan(`http://127.0.0.1:${port}/`, { browser, maxPages: 1, timeout: 10_000 });
    assert.ok(hits.includes("/redirect"));
    assert.deepEqual(hits.filter((h) => h.startsWith("/leak")), []);
  } finally {
    await browser.close();
    server.close();
  }
});

test("with allowPrivateUrl false the host of url is not trusted either", async () => {
  const site = mkdtempSync(join(tmpdir(), "rechtzeitig-ssrf-"));
  writeFileSync(join(site, "index.html"), "<p>Hallo</p>");
  await assert.rejects(scanFixture(site, { allowPrivateUrl: false }), BlockedHostError);
});

test("WebRTC sends no UDP past the proxy: a STUN server on a local port gets no packet", async () => {
  const udp = createSocket("udp4");
  let packets = 0;
  udp.on("message", () => packets++);
  await new Promise<void>((done) => udp.bind(0, "127.0.0.1", done));
  const browser = await testBrowser();
  try {
    const page = await browser.newPage();
    const candidates = await page.evaluate(async (stun) => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
      pc.createDataChannel("probe");
      const found: string[] = [];
      pc.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate); };
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((done) => {
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") done(undefined); };
        setTimeout(done, 5_000);
      });
      pc.close();
      return found;
    }, `stun:127.0.0.1:${udp.address().port}`);
    assert.deepEqual(candidates.filter((c) => / udp /i.test(c)), [], "no UDP candidate");
    assert.equal(packets, 0, "the STUN port received nothing");
  } finally {
    await browser.close();
    udp.close();
  }
});
