import {
  AppsScript,
  AppsScriptRouter,
  type AppsScriptMiddleware,
  type AppsScriptPostRequest,
} from "../../../dist/index";

const systemStatus: AppsScriptMiddleware<{}, { initialized: boolean }> = (context, next) => {
  context.state.set("initialized", true);
  return next();
};

const router = new AppsScriptRouter<AppsScriptPostRequest, { initialized: boolean }>()
  .route("status", (request, context) => {
    const initialized: boolean = context.state.get("initialized");
    return ContentService.createTextOutput(`${initialized} ${request.text()}`);
  });

export const app = new AppsScript()
  .get((request, context) => {
    const path: string | undefined = request.path();
    const token: string | undefined = request.query("token");
    void path;
    void token;
    const initialized: boolean = context.state.get("initialized");
    return HtmlService.createHtmlOutput(String(initialized));
  }, [systemStatus])
  .post((request, context) =>
    router.dispatch(request.query("path"), request, context), [systemStatus],
  );

new AppsScript<{ initialized: boolean }>().post((request, context) => {
  // @ts-expect-error The published declarations also require guaranteed state.
  return router.dispatch("status", request, context);
});
