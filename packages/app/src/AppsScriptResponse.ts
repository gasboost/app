export type AppsScriptHttpOutput =
  | GoogleAppsScript.Content.TextOutput
  | GoogleAppsScript.HTML.HtmlOutput;

export class AppsScriptResponse<T> {
  public readonly contents: string;

  constructor(result: T) {
    this.contents = JSON.stringify(result);
  }
}
