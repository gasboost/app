import assert from "node:assert/strict";

export function smokeService(require) {
  const {
    AppsScript,
    AppsScriptRouter,
    AppsScriptError,
  } = require("@gasboost/app");
  const {
    MicroServiceClient,
    AppsScriptRpcError,
  } = require("@gasboost/client/service");
  assert.equal(require.cache[require.resolve("@gasboost/client")], undefined);

  globalThis.ContentService = {
    MimeType: { JSON: "application/json" },
    createTextOutput: (text) => ({
      setMimeType(type) {
        assert.equal(type, "application/json");
        return { text };
      },
    }),
  };
  const input = {
    parse(value) {
      if (typeof value?.amount !== "number")
        throw new Error("private validation detail");
      return { amount: value.amount };
    },
  };
  let received;
  let skippedCalls = 0;
  const skipped = { input, handle: () => ++skippedCalls };
  const router = new AppsScriptRouter()
    .route("create & save", {
      input,
      handle(value, context, metadata) {
        received = { value, metadata, type: context.invocation.type };
        return { total: value.amount * 2 };
      },
    })
    .route("denied", skipped, [
      () => new AppsScriptError({ code: "DENIED", message: "Access denied" }),
    ])
    .route("http-denied", skipped, [
      () => ContentService.createTextOutput("private reason"),
    ])
    .route("empty-denied", skipped, [() => undefined])
    .route("non-finite", { input, handle: () => [NaN] })
    .route("undefined", { input, handle: () => undefined })
    .route("invalid-field", { input, handle: () => ({ value: undefined }) })
    .route("pass", { input, handle: () => null }, [(_context, next) => next()])
    .route("known", {
      input,
      handle() {
        throw new AppsScriptError({ code: "DENIED", message: "Forbidden" });
      },
    })
    .route("unknown", {
      input,
      handle() {
        throw new Error("private detail");
      },
    })
    .route("async", { input, handle: async () => true })
    .route("blocked", { input, handle: () => true }, [
      () => {
        throw new AppsScriptError({ code: "BLOCKED", message: "Blocked" });
      },
    ]);
  const app = new AppsScript().post((request, context) =>
    router.dispatch(request.query("rpc"), request, context),
  );
  const url = "https://example.test/exec";
  let request;
  globalThis.UrlFetchApp = {
    fetch(target, options) {
      request = { target, ...options };
      const output = app.callPost({
        parameter: Object.fromEntries(new URL(target).searchParams),
        postData: { contents: options.payload },
      });
      return { getResponseCode: () => 200, getContentText: () => output.text };
    },
  };
  let count = 0;
  const client = new MicroServiceClient({
    url,
    queryPath: "rpc",
    metadataProviders: [
      () => ({ trace: ++count, token: "old" }),
      () => ({ token: "private token" }),
    ],
  });
  const value = { amount: 42 };
  assert.deepEqual(client.call("create & save", value), { total: 84 });
  const metadata = { trace: 1, token: "private token" };
  assert.deepEqual(received, { value, metadata, type: "post" });
  assert.deepEqual(request, {
    target: url + "?rpc=create%20%26%20save",
    method: "post",
    contentType: "application/json",
    followRedirects: true,
    muteHttpExceptions: true,
    payload: JSON.stringify({ input: value, metadata }),
  });
  client.call("create & save", value);
  assert.equal(received.metadata.trace, 2);
  function fails(key, data, code, message) {
    assert.throws(
      () => client.call(key, data),
      (error) => {
        assert(error instanceof AppsScriptRpcError);
        assert.equal(error.code, code);
        if (message) assert.equal(error.message, message);
        assert(!String(error.stack).includes("private "));
        return true;
      },
    );
  }
  fails("create & save", {}, "INVALID_INPUT");
  fails("known", value, "DENIED", "Forbidden");
  fails("blocked", value, "BLOCKED");
  fails("denied", value, "DENIED", "Access denied");
  fails("http-denied", value, "SERVICE_REJECTED", "Service request rejected");
  fails("empty-denied", value, "SERVICE_REJECTED");
  assert.equal(skippedCalls, 0);
  fails("non-finite", value, "INTERNAL_ERROR");
  fails("undefined", value, "INTERNAL_ERROR");
  fails("invalid-field", value, "INTERNAL_ERROR");
  assert.equal(client.call("pass", value), null);
  fails("unknown", value, "INTERNAL_ERROR");
  fails("async", value, "INTERNAL_ERROR");
  for (const contents of ["{", "null", '{"input":{},"metadata":[]}']) {
    const output = app.callPost({
      parameter: { rpc: "known" },
      postData: { contents },
    });
    assert.equal(JSON.parse(output.text).error.code, "INVALID_INPUT");
  }
  for (const [status, body, code] of [
    [302, "private redirect", "TRANSPORT_ERROR"],
    [500, "private error", "TRANSPORT_ERROR"],
    [200, "<html>private</html>", "INVALID_RESPONSE"],
    [200, '{"error":"private"}', "INVALID_RESPONSE"],
    [200, '{"result":1,"error":{}}', "INVALID_RESPONSE"],
  ]) {
    globalThis.UrlFetchApp.fetch = () => ({
      getResponseCode: () => status,
      getContentText: () => body,
    });
    fails("known", value, code);
  }
  globalThis.UrlFetchApp.fetch = () => {
    throw new Error("private token");
  };
  fails("known", value, "TRANSPORT_ERROR");
}
