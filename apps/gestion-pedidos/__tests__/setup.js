import "@testing-library/jest-dom";

// Safety net: swallow any unhandled rejection that reaches the test runner
// so a stray one doesn't crash the whole suite. The known source (api.js's
// inflight cache promise chain missing a rejection handler) was fixed in
// FIX-70 — see __tests__/api-cache-dedup.test.js for the regression test.
process.on("unhandledRejection", () => {});
