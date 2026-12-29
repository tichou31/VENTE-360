-- TEST ONLY. Run exclusively after confirming the Cloudflare dashboard database
-- ID is 845d3df3-22da-4964-a20f-9ff0db214da5 (vente360-test).
-- This schema alone DOES NOT enable anything. Marker row must be installed
-- manually with a SHA-256 digest of the random preview runtime token.
CREATE TABLE IF NOT EXISTS v10_shop_test_marker (
 id INTEGER PRIMARY KEY CHECK(id=1),
 database_id TEXT NOT NULL CHECK(database_id='845d3df3-22da-4964-a20f-9ff0db214da5'),
 token_hash TEXT NOT NULL CHECK(length(token_hash)=64)
);
CREATE TABLE IF NOT EXISTS v10_shop_orders (
 request_id TEXT PRIMARY KEY NOT NULL,
 request_hash TEXT NOT NULL,
 order_id TEXT NOT NULL UNIQUE,
 reference TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','reviewed','cancelled')),
 total_cents INTEGER NOT NULL CHECK(total_cents>=0),
 customer TEXT NOT NULL CHECK(json_valid(customer)),
 fulfillment TEXT NOT NULL CHECK(fulfillment IN ('pickup','shipping')),
 lines TEXT NOT NULL CHECK(json_valid(lines))
);
CREATE INDEX IF NOT EXISTS v10_shop_orders_date ON v10_shop_orders(created_at DESC,order_id DESC);
CREATE TABLE IF NOT EXISTS v10_shop_attempts (
 scope TEXT NOT NULL,window_start INTEGER NOT NULL,attempts INTEGER NOT NULL CHECK(attempts>=1),
 PRIMARY KEY(scope,window_start)
);
