#!/usr/bin/env node
/**
 * Real Headless Chrome (CDP) Browser Performance Benchmark against `next start`.
 * Measures TTFB, FCP, LCP, CLS, JS transfer bytes, Image transfer bytes, and total load time
 * for Cold and Warm page loads across Home, Profile, Discover, Activity, Travel, and Chats.
 *
 * Usage:
 *   node --env-file=.env scripts/bench-browser.mjs
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { MongoClient, ObjectId } from "mongodb";
import jwt from "jsonwebtoken";

const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
const jwtSecret = process.env.JWT_SECRET || "travally-fallback-secret-for-dev";

async function getFixture() {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db("travally");
  const sampleConv = await db.collection("Conversation").findOne({ type: "DIRECT" });
  const targetUserId = sampleConv?.participantIds?.[0];
  const user = targetUserId && ObjectId.isValid(targetUserId)
    ? await db.collection("User").findOne({ _id: new ObjectId(targetUserId) })
    : await db.collection("User").findOne({});
  const [activity, trip] = await Promise.all([
    db.collection("Activity").findOne({ status: "OPEN" }, { projection: { _id: 1 } }),
    db.collection("TravelPlan").findOne({ status: "OPEN" }, { projection: { _id: 1 } }),
  ]);
  await client.close();

  const token = jwt.sign(
    {
      userId: user._id.toString(),
      email: user.email,
      role: user.role || "USER",
      ...(user.activeSessionToken ? { sessionToken: user.activeSessionToken } : {}),
    },
    jwtSecret,
    { expiresIn: "1d" }
  );

  return {
    token,
    userId: user._id.toString(),
    activityId: activity?._id?.toString(),
    tripId: trip?._id?.toString(),
  };
}

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timeout waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    };
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

async function measurePage(cdp, url) {
  let jsBytes = 0;
  let imageBytes = 0;
  let totalBytes = 0;
  let requestsCount = 0;
  const reqTypes = new Map();

  const onReq = (p) => {
    requestsCount++;
    reqTypes.set(p.requestId, p.type);
  };
  const onDone = (p) => {
    const t = reqTypes.get(p.requestId) || "Other";
    const len = p.encodedDataLength || 0;
    totalBytes += len;
    if (t === "Script") jsBytes += len;
    if (t === "Image") imageBytes += len;
  };

  cdp.on("Network.requestWillBeSent", onReq);
  cdp.on("Network.loadingFinished", onDone);

  const navStart = performance.now();
  await cdp.send("Page.navigate", { url });
  await new Promise((resolve) => {
    const handler = () => resolve();
    cdp.on("Page.loadEventFired", handler);
    setTimeout(resolve, 12000);
  });
  // Allow LCP / hydration / initial client fetches to settle
  await new Promise((r) => setTimeout(r, 1200));
  const wallMs = Math.round(performance.now() - navStart);

  const evalRes = await cdp.send("Runtime.evaluate", {
    returnByValue: true,
    expression: `(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const paints = performance.getEntriesByType('paint');
      const fcp = paints.find(p => p.name === 'first-contentful-paint')?.startTime || null;
      const lcpEntries = performance.getEntriesByType('largest-contentful-paint');
      const lcp = lcpEntries.length ? lcpEntries[lcpEntries.length - 1].startTime : null;
      let cls = 0;
      for (const e of performance.getEntriesByType('layout-shift')) {
        if (!e.hadRecentInput) cls += e.value;
      }
      return {
        ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
        domInteractiveMs: nav ? Math.round(nav.domInteractive) : null,
        loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
        fcpMs: fcp !== null ? Math.round(fcp) : null,
        lcpMs: lcp !== null ? Math.round(lcp) : null,
        cls: Number(cls.toFixed(4)),
      };
    })()`,
  });

  // Remove listeners
  cdp.listeners.set("Network.requestWillBeSent", []);
  cdp.listeners.set("Network.loadingFinished", []);
  cdp.listeners.set("Page.loadEventFired", []);

  const metrics = evalRes?.result?.value || {};
  return {
    ...metrics,
    wallMs,
    requestsCount,
    jsKB: Math.round(jsBytes / 1024),
    imageKB: Math.round(imageBytes / 1024),
    totalKB: Math.round(totalBytes / 1024),
  };
}

async function main() {
  const fixture = await getFixture();
  const port = 3120;
  const baseUrl = `http://127.0.0.1:${port}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "travally-chrome-"));

  const server = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"],
    { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"] }
  );

  const chrome = spawn(
    CHROME_PATH,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--remote-debugging-port=9225",
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    await waitForHttp(`${baseUrl}/api/health`);
    await waitForHttp("http://127.0.0.1:9225/json/list");
    const targets = await (await fetch("http://127.0.0.1:9225/json/list")).json();
    const pageTarget = targets.find((t) => t.type === "page") || targets[0];

    const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Network.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Performance.enable");

    // Inject LCP & CLS observer script on every new document
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        new PerformanceObserver(() => {}).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(() => {}).observe({ type: 'layout-shift', buffered: true });
      `,
    });

    // Set authenticated session cookie
    await cdp.send("Network.setCookie", {
      name: "travally_session",
      value: fixture.token,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    });

    const pages = [
      { name: "home", path: "/" },
      { name: "profile", path: `/profile/${fixture.userId}` },
      { name: "discover", path: "/discover" },
      ...(fixture.activityId ? [{ name: "activity", path: `/activities/${fixture.activityId}` }] : []),
      ...(fixture.tripId ? [{ name: "travel", path: `/travel/${fixture.tripId}` }] : []),
      { name: "chats", path: "/chats" },
    ];

    const report = {};
    for (const p of pages) {
      // Cold: clear browser cache
      await cdp.send("Network.clearBrowserCache");
      const cold = await measurePage(cdp, `${baseUrl}${p.path}`);
      // Warm: navigate again with browser + server cache warm
      const warm = await measurePage(cdp, `${baseUrl}${p.path}`);
      report[p.name] = { cold, warm };
    }

    cdp.close();
    console.log(JSON.stringify(report, null, 2));
  } finally {
    chrome.kill("SIGKILL");
    server.kill("SIGTERM");
    setTimeout(() => {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }, 500);
  }
}

main().catch((err) => {
  console.error("Browser benchmark failed:", err);
  process.exit(1);
});
