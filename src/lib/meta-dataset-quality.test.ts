import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { META_GRAPH_API_VERSION } from "./meta-capi.ts";
import {
  compareWithStore,
  fetchMetaDatasetQuality,
  parseDatasetQuality,
  readMetaSignalReport,
  readStoreSentCounts,
  STORE_SENT_WINDOW_DAYS,
  verdictOf,
} from "./meta-dataset-quality.ts";
import { classifyMetaDataset } from "./operational-health.ts";

const TOKEN = "EAAB-secret-token-value";
const NOW = Date.parse("2026-12-02T12:00:00.000Z");

/** The Purchase row Meta returned for petanisejahtera.com on 2026-12-02, trimmed. */
const purchase = (serverEvents: number, emq = 6.1) => ({
  event_name: "Purchase",
  event_match_quality: {
    composite_score: emq,
    match_key_feedback: [
      { identifier: "phone", coverage: { percentage: 4 } },
      { identifier: "fbc", coverage: { percentage: 99.7 } },
    ],
    diagnostics: [{ name: "Server sending client IP addresses with multiple users", percentage: 68.7 }],
  },
  event_coverage: { percentage: 100 },
  dedupe_key_feedback: [
    {
      dedupe_key: "event_id",
      browser_events_with_dedupe_key: { percentage: 100 },
      server_events_with_dedupe_key: { percentage: 100 },
    },
  ],
  acr: { percentage: 136.2 },
  event_delay: { total_events: serverEvents },
});

const metaBody = (purchaseAtMeta: number) => ({
  web: [
    { event_name: "__missing_event" },
    { event_name: "SubscribedButtonClick" },
    { event_name: "ViewContent", event_delay: { total_events: 20_956 } },
    purchase(purchaseAtMeta),
  ],
});

const fakeFetch = (status: number, body: unknown, seen: string[] = []) =>
  (async (input: URL | RequestInfo) => {
    seen.push(String(input));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

function outboxDatabase(rows: Array<[string, string, string]>) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(
    "CREATE TABLE capi_event_outbox (id INTEGER PRIMARY KEY, event_name TEXT, status TEXT, created_at TEXT)",
  );
  const insert = sqlite.prepare("INSERT INTO capi_event_outbox (event_name, status, created_at) VALUES (?, ?, ?)");
  for (const row of rows) insert.run(...row);
  const database = {
    prepare: (sql: string) => ({
      bind: (...values: string[]) => ({
        all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
      }),
    }),
  };
  return database as unknown as D1Database;
}

const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

test("Meta's reply is read per event; internal and automatic rows carry no store signal", () => {
  const events = parseDatasetQuality(metaBody(5_743));
  assert.deepEqual(events.map((event) => event.eventName), ["SubscribedButtonClick", "ViewContent", "Purchase"]);
  const p = events.find((event) => event.eventName === "Purchase")!;
  assert.equal(p.serverEvents, 5_743);
  assert.equal(p.emq, 6.1);
  assert.equal(p.eventIdServer, 100);
  assert.deepEqual(p.keys[0], { identifier: "phone", percentage: 4 });
  assert.equal(p.diagnostics.length, 1);
  assert.deepEqual(parseDatasetQuality(null), []);
  assert.deepEqual(parseDatasetQuality({ web: "nope" }), []);
});

test("a pixel shared with another sender is called foreign; matching counts are not", () => {
  const events = parseDatasetQuality(metaBody(5_743));
  const shared = compareWithStore(events, { Purchase: 489, ViewContent: 20_828 });
  // Automatic browser events are dropped; the store's events are listed Purchase first.
  assert.deepEqual(shared.map((entry) => entry.eventName), ["Purchase", "ViewContent"]);
  const p = shared.find((entry) => entry.eventName === "Purchase")!;
  assert.equal(p.foreign, true);
  assert.equal(p.excess, 5_254);
  assert.equal(shared.find((entry) => entry.eventName === "ViewContent")!.foreign, false);
  assert.equal(verdictOf(shared), "foreign-sender");

  // Meta's count a little above ours is window noise, not a second sender.
  const own = compareWithStore(parseDatasetQuality(metaBody(520)), { Purchase: 489, ViewContent: 20_828 });
  assert.equal(verdictOf(own), "dataset-matches");
  // A small store: 55 at Meta against 6 sent is under the floor (6 × 1.5 + 50 = 59), and stays quiet.
  assert.equal(verdictOf(compareWithStore(parseDatasetQuality({ web: [purchase(55)] }), { Purchase: 6 })), "dataset-matches");
  assert.equal(verdictOf(compareWithStore(parseDatasetQuality({ web: [purchase(70)] }), { Purchase: 6 })), "foreign-sender");
  assert.equal(verdictOf(compareWithStore([], {})), "no-server-events");
});

test("the store side counts only delivered events inside the window", async () => {
  const database = outboxDatabase([
    ["Purchase", "sent", daysAgo(1)],
    ["Purchase", "sent", daysAgo(STORE_SENT_WINDOW_DAYS - 1)],
    ["Purchase", "sent", daysAgo(STORE_SENT_WINDOW_DAYS + 1)],
    ["Purchase", "failed", daysAgo(1)],
    ["PageView", "pending", daysAgo(1)],
  ]);
  assert.deepEqual(await readStoreSentCounts(database, NOW), { Purchase: 2 });
});

test("the token reaches Meta and nowhere else, not even in a refusal", async () => {
  const seen: string[] = [];
  const ok = await fetchMetaDatasetQuality("864827328016064", TOKEN, fakeFetch(200, metaBody(10), seen));
  assert.equal(ok.ok, true);
  const url = new URL(seen[0]);
  assert.equal(url.origin + url.pathname, `https://graph.facebook.com/${META_GRAPH_API_VERSION}/dataset_quality`);
  assert.equal(url.searchParams.get("dataset_id"), "864827328016064");
  assert.equal(url.searchParams.get("access_token"), TOKEN);

  const refused = await fetchMetaDatasetQuality(
    "1",
    TOKEN,
    fakeFetch(400, { error: { message: `(#100) Missing Permission for ${TOKEN}` } }),
  );
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && !refused.reason.includes(TOKEN), "the token is scrubbed from the reason");

  const thrown = await fetchMetaDatasetQuality("1", TOKEN, (async () => {
    throw new Error(`socket closed ${TOKEN}`);
  }) as typeof fetch);
  assert.ok(!thrown.ok && !thrown.reason.includes(TOKEN));

  const report = await readMetaSignalReport(
    outboxDatabase([["Purchase", "sent", new Date().toISOString()]]),
    { metaPixelId: "864827328016064", metaCapiToken: TOKEN },
    fakeFetch(200, metaBody(5_743)),
  );
  assert.equal(report.state, "ok");
  assert.ok(!JSON.stringify(report).includes(TOKEN), "the report never carries the token");
});

test("the health signal is red only for a foreign sender, amber when Meta cannot be asked", async () => {
  const database = outboxDatabase([["Purchase", "sent", new Date().toISOString()]]);
  const config = { metaPixelId: "864827328016064", metaCapiToken: TOKEN };

  const foreign = classifyMetaDataset(await readMetaSignalReport(database, config, fakeFetch(200, metaBody(5_743))), NOW);
  assert.equal(foreign.state, "degraded");
  assert.equal(foreign.reason, "foreign-sender");
  assert.equal(foreign.metrics.purchaseAtMeta, 5_743);
  assert.equal(foreign.metrics.purchaseEmq, 6.1);

  const matches = classifyMetaDataset(
    await readMetaSignalReport(database, config, fakeFetch(200, { web: [purchase(1)] })),
    NOW,
  );
  assert.equal(matches.state, "healthy");
  // Any one event is enough: ViewContent at Meta with none sent by the store is foreign too.
  const viewContentOnly = classifyMetaDataset(
    await readMetaSignalReport(database, config, fakeFetch(200, metaBody(1))),
    NOW,
  );
  assert.equal(viewContentOnly.reason, "foreign-sender");

  const refused = classifyMetaDataset(
    await readMetaSignalReport(database, config, fakeFetch(400, { error: { message: "Missing Permission" } })),
    NOW,
  );
  assert.equal(refused.state, "unknown");
  assert.equal(refused.reason, "dataset-unreadable");

  const none = classifyMetaDataset(await readMetaSignalReport(database, { metaPixelId: "", metaCapiToken: "" }), NOW);
  assert.equal(none.reason, "meta-not-configured");
  assert.equal(classifyMetaDataset(null, NOW).reason, "unreadable");
});


test("a successful HTTP response without a quality dataset is unavailable, not an empty dataset", async () => {
  for (const body of [null, {}, { web: "bad" }, { error: { message: "refused" }, web: [] }]) {
    const result = await fetchMetaDatasetQuality("12345", TOKEN, fakeFetch(200, body));
    assert.equal(result.ok, false);
  }
  const empty = await fetchMetaDatasetQuality("12345", TOKEN, fakeFetch(200, { web: [] }));
  assert.equal(empty.ok, true);
});

test("store counts use the documented seven-day window and distinguish SQLite's text-date trap", async () => {
  assert.equal(STORE_SENT_WINDOW_DAYS, 7);
  const database = outboxDatabase([
    ["Purchase", "sent", daysAgo(6)],
    ["Purchase", "sent", daysAgo(8)],
    ["Purchase", "sent", "2026-11-25T01:00:00.000Z"],
    ["Purchase", "sent", "2026-11-25T13:00:00.000Z"],
  ]);
  assert.deepEqual(await readStoreSentCounts(database, NOW), { Purchase: 2 });
});
