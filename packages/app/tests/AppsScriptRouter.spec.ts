import { describe, expect, it, vi } from "vitest";
import {
  AppsScript,
  AppsScriptRouter,
  type AppsScriptContext,
  type AppsScriptMiddleware,
  type AppsScriptPostRequest,
} from "../src";

const event: GoogleAppsScript.Events.DoPost = {
  parameter: { path: "echo" },
  parameters: { path: ["echo"] },
  pathInfo: "overview",
  contextPath: "",
  contentLength: 9,
  queryString: "path=echo",
  postData: {
    contents: '{"id":42}',
    length: 9,
    name: "postData",
    type: "application/json",
  },
};

const textOutput = {} as GoogleAppsScript.Content.TextOutput;
const htmlOutput = {} as GoogleAppsScript.HTML.HtmlOutput;

describe("AppsScriptRouter", () => {
  it("dispatches GET by path and POST by query with the original request", () => {
    const get = vi.fn((request) => {
      expect(request.path()).toBe("overview");
      return htmlOutput;
    });
    const post = vi.fn((request: AppsScriptPostRequest) => {
      expect(request.query("path")).toBe("echo");
      expect(request.text()).toBe(event.postData.contents);
      expect(request.json<{ id: number }>()).toEqual({ id: 42 });
      return textOutput;
    });
    const getRouter = new AppsScriptRouter().route("overview", get);
    const postRouter = new AppsScriptRouter<AppsScriptPostRequest>().route(
      "echo", post,
    );
    const app = new AppsScript()
      .get((request, context) => {
        const output = getRouter.dispatch(request.path(), request, context);
        expect(get).toHaveBeenCalledWith(request, context);
        return output;
      })
      .post((request, context) => {
        const output = postRouter.dispatch(request.query("path"), request, context);
        expect(post).toHaveBeenCalledWith(request, context);
        return output;
      });

    expect(app.callGet(event)).toBe(htmlOutput);
    expect(post).not.toHaveBeenCalled();
    expect(app.callPost(event)).toBe(textOutput);
    expect(get).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledOnce();
  });

  it("shares Context and State and unwinds in reverse order", () => {
    type UserState = { user: string };
    type RequestState = UserState & { id: number };
    type RouteState = RequestState & { label: string };

    const order: string[] = [];
    const contexts: unknown[] = [];
    const states: unknown[] = [];
    const track = (name: string, context: AppsScriptContext<any, any>) => {
      order.push(name);
      contexts.push(context);
      states.push(context.state);
    };
    const common: AppsScriptMiddleware<{}, UserState> = (context, next) => {
      track("common before", context);
      context.state.set("user", "alice");
      const result = next();
      track("common after", context);
      return result;
    };
    const local: AppsScriptMiddleware<UserState, RequestState> = (context, next) => {
      track("post before", context);
      context.state.set("id", 42);
      const result = next();
      track("post after", context);
      return result;
    };
    const route: AppsScriptMiddleware<RequestState, RouteState> = (context, next) => {
      track("route before", context);
      context.state.set("label", `${context.state.get("user")}-${context.state.get("id")}`);
      const result = next();
      track("route after", context);
      return result;
    };
    const router = new AppsScriptRouter<AppsScriptPostRequest, RequestState>()
      .route("echo", (_request, context) => {
        track("route handler", context);
        expect(context.state.get("label")).toBe("alice-42");
        expect(context.invocation.type).toBe("post");
        return textOutput;
      }, [route]);
    const app = new AppsScript().use(common).post((request, context) => {
      track("post handler before", context);
      const result = router.dispatch(request.query("path"), request, context);
      track("post handler after", context);
      return result;
    }, [local]);

    expect(app.callPost(event)).toBe(textOutput);
    expect(order).toEqual([
      "common before",
      "post before",
      "post handler before",
      "route before",
      "route handler",
      "route after",
      "post handler after",
      "post after",
      "common after",
    ]);
    expect(new Set(contexts).size).toBe(1);
    expect(new Set(states).size).toBe(1);
  });

  it("snapshots each route's middleware and respects short circuits", () => {
    const block = vi.fn(() => htmlOutput);
    const skipped = vi.fn((_context, next) => next());
    const blockedHandler = vi.fn(() => textOutput);
    const allowedHandler = vi.fn(() => textOutput);
    const replacement = vi.fn((_context, next) => next());
    const middlewares: [AppsScriptMiddleware, AppsScriptMiddleware] = [block, skipped];
    const router = new AppsScriptRouter()
      .route("blocked", blockedHandler, middlewares)
      .route("overview", allowedHandler);

    middlewares[0] = replacement;

    const app = new AppsScript().get((request, context) => {
      expect(router.dispatch("blocked", request, context)).toBe(htmlOutput);
      return router.dispatch(request.path(), request, context);
    });

    expect(app.callGet(event)).toBe(textOutput);
    expect(block).toHaveBeenCalledOnce();
    expect(skipped).not.toHaveBeenCalled();
    expect(blockedHandler).not.toHaveBeenCalled();
    expect(replacement).not.toHaveBeenCalled();
    expect(allowedHandler).toHaveBeenCalledOnce();
  });

  it("keeps next() guards local to each nested dispatch and invocation", () => {
    const innerHandler = vi.fn(() => textOutput);
    const forward: AppsScriptMiddleware = (_context, next) => next();
    const twice: AppsScriptMiddleware = (_context, next) => {
      next();
      return next();
    };
    const router = new AppsScriptRouter();
    router.route("inner", innerHandler, [forward])
      .route("outer", (request, context) => {
        return router.dispatch("inner", request, context);
      }, [forward])
      .route("twice", (request, context) => {
        return router.dispatch("outer", request, context);
      }, [twice]);

    const app = new AppsScript().get((request, context) => {
      return router.dispatch(request.query("path"), request, context);
    }, [forward]);
    const invoke = (path: string) =>
      app.callGet({ ...event, parameter: { path } });

    expect(invoke("outer")).toBe(textOutput);
    expect(() => invoke("twice")).toThrow("next() called multiple times.");
    expect(invoke("outer")).toBe(textOutput);
    expect(innerHandler).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid keys and preserves the first registration", () => {
    const handler = vi.fn(() => textOutput);
    const router = new AppsScriptRouter().route("overview", handler);
    expect(() => router.route("", () => htmlOutput)).toThrow("must not be empty");
    expect(() => router.route("overview", () => htmlOutput)).toThrow(
      "already registered",
    );

    const app = new AppsScript().get((request, context) => {
      expect(() => router.dispatch(undefined, request, context)).toThrow(
        "Route key is required.",
      );
      expect(() => router.dispatch("", request, context)).toThrow(
        "Route key is required.",
      );
      for (const key of ["Overview", " overview", "toString"]) {
        expect(() => router.dispatch(key, request, context)).toThrow(
          "Route key is not registered.",
        );
      }
      return router.dispatch("overview", request, context);
    });

    expect(app.callGet(event)).toBe(textOutput);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("rejects a Promise returned by route middleware", () => {
    const asynchronous: AppsScriptMiddleware = async (_context, next) => next();
    const router = new AppsScriptRouter().route("overview", () => textOutput, [
      asynchronous,
    ]);
    const app = new AppsScript().get((request, context) =>
      router.dispatch(request.path(), request, context),
    );

    expect(() => app.callGet(event)).toThrow("must return synchronously");
  });
});

it("keeps MCP JSON-RPC POST bodies and outputs untouched alongside service routes", () => {
  const message = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  const router = new AppsScriptRouter<AppsScriptPostRequest>()
    .route("service", {
      input: { parse: String },
      handle: (input) => input,
    })
    .route("mcp", (request) => {
      expect(request.json()).toEqual(message);
      return textOutput;
    });
  const app = new AppsScript().post((request, context) =>
    router.dispatch(request.query("path"), request, context),
  );
  expect(app.callPost({
    ...event,
    parameter: { path: "mcp" },
    postData: { ...event.postData, contents: JSON.stringify(message) },
  })).toBe(textOutput);
});
