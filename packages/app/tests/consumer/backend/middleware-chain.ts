import {
  AppsScriptContext,
  AppsScriptMiddlewareChain,
  AppsScriptState,
  type AppsScriptMiddleware,
  type MiddlewareChainOutput,
  type ValidMiddlewareChain,
} from "@gasboost/app";

type Session = { user: string };
type ToolState = { allowed: boolean };

const order: string[] = [];
const allow: AppsScriptMiddleware<Session, Session & ToolState> = (context, next) => {
  order.push("inner before");
  context.state.set("allowed", context.state.get("user") === "alice");
  const result = next();
  order.push("inner after");
  return result;
};
const toolMiddlewares = [allow] as const satisfies ValidMiddlewareChain<
  Session,
  readonly [typeof allow]
>;
const toolOutput: MiddlewareChainOutput<Session, typeof toolMiddlewares> = {
  user: "alice",
  allowed: true,
};

const state = new AppsScriptState<Session, Session>();
state.set("user", toolOutput.user);
const context = new AppsScriptContext(state, { type: "call", name: "tool", input: undefined });

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const outer: AppsScriptMiddleware<Session> = (outerContext, next) => {
  assert(outerContext === context, "Outer middleware must receive the same Context");
  order.push("outer before");
  const result = next();
  order.push("outer after");
  return result;
};

const nestedResult = AppsScriptMiddlewareChain.execute(context, (outerContext) => {
  return AppsScriptMiddlewareChain.execute(outerContext, (toolContext) => {
    assert(toolContext === context, "Nested handler must receive the same Context");
    assert(toolContext.state === state, "Nested handler must receive the same State");
    order.push("handler");
    const allowed: boolean = toolContext.state.get("allowed");
    return allowed;
  }, toolMiddlewares);
}, [outer]);

assert(nestedResult === true, "Handler must receive the middleware output State");
assert(
  order.join(",") === "outer before,inner before,handler,inner after,outer after",
  "Nested chains must unwind in reverse order",
);

const blocked: AppsScriptMiddleware<Session> = () => "blocked";
const shortCircuitResult = AppsScriptMiddlewareChain.execute(context, () => {
  throw new Error("Short circuit must skip the handler");
}, [blocked, allow]);
assert(shortCircuitResult === "blocked", "Short circuit must return its result");
assert(order.length === 5, "Short circuit must skip later middleware");

const twice: AppsScriptMiddleware<Session> = (_context, next) => {
  next();
  return next();
};
let duplicateNext: unknown;
try {
  AppsScriptMiddlewareChain.execute(context, () => "once", [twice]);
} catch (error) {
  duplicateNext = error;
}
assert(
  duplicateNext instanceof Error && duplicateNext.message === "next() called multiple times.",
  "The executor must reject duplicate next() calls",
);
const secondResult = AppsScriptMiddlewareChain.execute(context, () => "again", [outer]);
assert(secondResult === "again", "Each execution must have its own next() guard");

function checkTypes(
  optionalContext: AppsScriptContext<Session>,
  unionContext: AppsScriptContext<Session | { guest: boolean }, Session | { guest: boolean }>,
): void {
  // @ts-expect-error Tool middleware requires a guaranteed session.
  AppsScriptMiddlewareChain.execute(optionalContext, () => undefined, toolMiddlewares);
  // @ts-expect-error The guest branch does not guarantee a session.
  AppsScriptMiddlewareChain.execute(unionContext, () => undefined, toolMiddlewares);
  AppsScriptMiddlewareChain.execute(context, (otherToolContext) => {
    // @ts-expect-error Tool-local State is unavailable in another chain.
    otherToolContext.state.get("allowed");
  }, []);
}
