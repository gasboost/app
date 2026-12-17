import {
  AppsScript,
  AppsScriptRouter,
  type AppsScriptHttpRequest,
  type AppsScriptMiddleware,
  type AppsScriptPostRequest,
} from "../src";

type SessionState = { user: string };
type TenantState = { tenant: number };
type AccessState = { allowed: boolean };
type ExtraState = { locale: string };

const output = {} as GoogleAppsScript.Content.TextOutput;

const session: AppsScriptMiddleware<{}, SessionState> = (context, next) => {
  context.state.set("user", "alice");
  return next();
};

const tenant: AppsScriptMiddleware<SessionState, SessionState & TenantState> = (
  context, next,
) => {
  context.state.set("tenant", context.state.get("user").length);
  return next();
};

const access: AppsScriptMiddleware<
  TenantState,
  TenantState & AccessState
> = (context, next) => {
  context.state.set("allowed", context.state.get("tenant") > 0);
  return next();
};

const postRouter = new AppsScriptRouter<
  AppsScriptPostRequest,
  SessionState,
  SessionState & ExtraState
>()
  .route("one", (request, context) => {
    const text: string = request.text();
    const body: { id: string } = request.json<{ id: string }>();
    const user: string = context.state.get("user");
    const tenantId: number = context.state.get("tenant");
    const allowed: boolean = context.state.get("allowed");
    const locale: string | undefined = context.state.get("locale");
    // @ts-expect-error A declared key without a guarantee is optional.
    const requiredLocale: string = context.state.get("locale");
    return output;
  }, [tenant, access])
  .route("two", (_request, context) => {
    // @ts-expect-error State produced in a different route is unavailable.
    context.state.get("tenant");
    return output;
  });

const getRouter = new AppsScriptRouter().route("one", (request, context) => {
  const getRequest: AppsScriptHttpRequest = request;
  // @ts-expect-error GET requests have no body API.
  request.json();
  const user: string = context.state.get("user");
  return output;
}, [session]);

new AppsScript<ExtraState>()
  .get((request, context) => {
    // @ts-expect-error A POST router requires a POST request.
    postRouter.dispatch("one", request, context);
    return getRouter.dispatch(request.path(), request, context);
  }, [session])
  .post((request, context) => {
    // @ts-expect-error The router's local state does not propagate to the caller.
    context.state.get("tenant");
    return postRouter.dispatch(request.query("path"), request, context);
  }, [session]);

new AppsScript<SessionState & ExtraState>().post((request, context) => {
  // @ts-expect-error Declared state is insufficient without a middleware guarantee.
  return postRouter.dispatch("one", request, context);
});

new AppsScript<ExtraState>().post((request, context) => {
  // @ts-expect-error The outer context does not provide SessionState.
  return postRouter.dispatch("one", request, context);
});

new AppsScript()
  .use(session)
  .post((request, context) => {
    return new AppsScriptRouter<AppsScriptPostRequest, SessionState>()
      .route("one", () => output, [tenant, access])
      .dispatch("one", request, context);
  });

new AppsScriptRouter().route("one", () => output, []);
// @ts-expect-error SessionState is required before tenant can execute.
new AppsScriptRouter().route("one", () => output, [tenant]);
// @ts-expect-error TenantState is required before access can execute.
postRouter.route("three", () => output, [access, tenant]);
// @ts-expect-error The dispatch key is a single value.
new AppsScript().get((request, context) => getRouter.dispatch(request.queries("path"), request, context));
// @ts-expect-error Route handlers must return a synchronous output.
getRouter.route("async", async () => output);

const input = { parse: (value: unknown) => String(value) };
const services = postRouter.route("lookup", {
  input,
  handle(id, context, metadata) {
    const tenantId: number = context.state.get("tenant");
    const trace: unknown = metadata?.trace;
    // @ts-expect-error Other routes cannot supply this state.
    context.state.get("allowed");
    return { id: id.toUpperCase(), tenantId };
  },
}, [tenant]);

// @ts-expect-error Service middleware requires the same state guarantees as HTTP routes.
services.route("bad", { input, handle: () => true }, [access]);
// @ts-expect-error Service handlers are synchronous.
services.route("async", { input, handle: async () => true });
// @ts-expect-error Service input parsers are synchronous.
services.route("asyncParse", { input: { parse: async () => 1 }, handle: () => true });

// @ts-expect-error Service routes require an explicit POST request type.
new AppsScriptRouter().route("service", { input, handle: () => true });
// @ts-expect-error GET routers cannot register a service after an HTTP route either.
getRouter.route("service", { input, handle: () => true });
