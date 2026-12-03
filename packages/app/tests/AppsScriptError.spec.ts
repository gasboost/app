import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppsScript, AppsScriptError, type AppsScriptMiddleware } from "../src";

async function failure(
  app: Pick<AppsScript, "dispatch">,
  ...args: Parameters<AppsScript["dispatch"]>
): Promise<Error> {
  try {
    await app.dispatch(...args);
  } catch (cause) {
    expect(cause).toBeInstanceOf(Error);
    return cause as Error;
  }
  throw new Error("Expected RPC failure");
}

describe("RPC error boundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exports an Error with an object constructor and an arbitrary public code", () => {
    const error = new AppsScriptError({
      code: "EMPLOYEE_ALREADY_EXISTS",
      message: "Employee already exists",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      code: "EMPLOYEE_ALREADY_EXISTS",
      message: "Employee already exists",
    });
  });

  it("serializes only code and message after presentation middleware converts a domain error", async () => {
    class DomainError extends Error {}
    const middleware: AppsScriptMiddleware = async (_context, next) => {
      try {
        return await next();
      } catch (cause) {
        if (cause instanceof DomainError) {
          const error = new AppsScriptError({
            code: "EMPLOYEE_ALREADY_EXISTS",
            message: "Employee already exists",
          });
          Object.assign(error, { secret: "internal secret" });
          throw error;
        }
        throw cause;
      }
    };
    const app = new AppsScript().use(middleware).calls({
      fail: async () => {
        throw new DomainError("internal secret");
      },
    });
    const error = await failure(app, "fail");
    expect(error.message).toBe(
      'GASBOOST_RPC_ERROR_V1:{"code":"EMPLOYEE_ALREADY_EXISTS","message":"Employee already exists"}',
    );
    // This is the existing @gasboost/vite catch/serialization contract.
    expect(
      JSON.parse(
        JSON.stringify({
          error: {
            name: error.name,
            message: error.message,
            stack: error.stack,
          },
        }),
      ),
    ).toEqual({ error: { name: "Error", message: error.message } });
    expect(JSON.stringify(error)).not.toContain("internal secret");
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    { name: "syncFailure", wrap: (handler: () => never) => handler },
    { name: "asyncFailure", wrap: (handler: () => never) => async () => handler() },
  ])("logs the original error in $name", async ({ name, wrap }) => {
    class StorageError extends Error {}
    const failToReadSheet = () => {
      throw Object.assign(
        new StorageError(
          'Sheet lookup failed. "access_token": "token-value", Authorization: Bearer header-value',
        ),
        { cause: new Error("nested secret"), secret: "extra secret" },
      );
    };
    const app = new AppsScript().call(name, wrap(failToReadSheet));
    const error = await failure(
      app,
      name,
      { id: "rpc input secret" },
      { authorization: "rpc metadata secret" },
    );

    const message =
      'GASBOOST_RPC_ERROR_V1:{"code":"INTERNAL_ERROR","message":"An unexpected error occurred"}';
    expect(error.message).toBe(message);
    expect(error.stack).toBeUndefined();

    expect(console.error).toHaveBeenCalledTimes(1);
    const [log] = vi.mocked(console.error).mock.calls[0]!;
    expect(log).toContain(
      `RPC "${name}" failed: StorageError: Sheet lookup failed.`,
    );
    expect(log).toMatch(/\n\s+at .*failToReadSheet/);
    expect(log).toContain("[REDACTED]");
    for (const secret of [
      "header-value",
      "token-value",
      "nested secret",
      "extra secret",
      "rpc input secret",
      "rpc metadata secret",
    ]) {
      expect(log).not.toContain(secret);
    }
  });

  it.each([
    ["token=Bearer sample-token; status=401", "token=[REDACTED]; status=401"],
    ["Authorization: Basic Zm9vOmJhcg==", "Authorization: [REDACTED]"],
    [
      'Authorization: Digest username="rpc-user", realm="rpc-realm", response="digest-value"',
      "Authorization: [REDACTED]",
    ],
    [
      String.raw`{"authorization":"Digest username=\"rpc-user\", response=\"digest-value\"","status":401}`,
      '{"authorization":[REDACTED],"status":401}',
    ],
    [
      "client_secret=sample-secret; status=401",
      "client_secret=[REDACTED]; status=401",
    ],
    [
      'clientSecret: "sample secret"; status=401',
      "clientSecret: [REDACTED]; status=401",
    ],
  ])("redacts credentials in the message and stack (%s)", async (raw, masked) => {
    const cause = new TypeError(
      `Upstream request failed (401). ${raw}\nRetry exhausted.`,
    );
    cause.stack = [
      `TypeError: ${cause.message}`,
      `    at readUpstream (Sheet.ts:14:8) ${raw}`,
      "    at fail (RPC.ts:5:2)",
    ].join("\n");
    const app = new AppsScript().call("fail", () => {
      throw cause;
    });

    await failure(app, "fail");

    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      [
        `[gasboost] RPC "fail" failed: TypeError: Upstream request failed (401). ${masked}`,
        "Retry exhausted.",
        `    at readUpstream (Sheet.ts:14:8) ${masked}`,
        "    at fail (RPC.ts:5:2)",
      ].join("\n"),
    );
  });

  it("logs a non-Error throw by type only", async () => {
    const app = new AppsScript().call("fail", () => {
      throw { secret: "internal secret" };
    });
    await failure(app, "fail");
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      '[gasboost] RPC "fail" failed: non-Error throw (object)',
    );
  });

  it("preserves the RPC error if logging throws", async () => {
    vi.mocked(console.error).mockImplementation(() => {
      throw new Error("logging unavailable");
    });
    const app = new AppsScript().call("fail", () => {
      throw new Error("handler failed");
    });
    const error = await failure(app, "fail");
    expect(error.message).toContain('"code":"INTERNAL_ERROR"');
    expect(error.stack).toBeUndefined();
  });

  it.each([
    new Error("internal secret"),
    "internal secret",
    { secret: "internal secret" },
    null,
    { code: "FORGED", message: "internal secret" },
    new Error(
      'GASBOOST_RPC_ERROR_V1:{"code":"FORGED","message":"internal secret"}',
    ),
  ])("normalizes unexpected throws: %s", async (cause) => {
    const app = new AppsScript().call("fail", () => {
      throw cause;
    });
    const error = await failure(app, "fail");
    expect(error.message).toBe(
      'GASBOOST_RPC_ERROR_V1:{"code":"INTERNAL_ERROR","message":"An unexpected error occurred"}',
    );
    expect(error.stack).toBeUndefined();
  });

  it("also protects result serialization and unknown RPC names", async () => {
    const app = new AppsScript().call("fail", () => ({
      toJSON() {
        throw new Error("internal secret");
      },
    }));
    for (const name of ["fail", "missing"]) {
      expect((await failure(app, name)).message).toContain(
        '"code":"INTERNAL_ERROR"',
      );
    }
  });

  it("preserves HTML GET/POST exceptions", () => {
    const cause = new Error("HTTP handler error");
    const app = new AppsScript()
      .get(() => {
        throw cause;
      })
      .post(() => {
        throw cause;
      });
    expect(() =>
      app.callGet({} as GoogleAppsScript.Events.AppsScriptHttpRequestEvent),
    ).toThrow(cause);
    expect(() => app.callPost({} as GoogleAppsScript.Events.DoPost)).toThrow(
      cause,
    );
  });
});
