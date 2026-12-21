# @gasboost/client

Google Apps Script Web アプリケーション向けの、フレームワーク非依存クライアントライブラリです。

`@gasboost/app` で定義した RPC 契約を利用して、フロントエンドから型安全に Google Apps Script のサーバー関数を呼び出せます。

また、RPC や任意の非同期処理を Job として管理する仕組みと、Google Apps Script Web アプリケーションの History 同期機能を提供します。

## インストール

```bash
pnpm add @gasboost/client
```

npm:

```bash
npm install @gasboost/client
```

## GAS 間の同期呼び出し

受信側は `@gasboost/app` 5.7.0 以降で、外部に公開する処理を `route` に登録します。次の例では入力検証に Zod を使います。同期の `parse(value: unknown)` を持つスキーマを利用できます。

```ts
// 受信側（@example/expense）
import { AppsScript, AppsScriptRouter, type AppsScriptPostRequest } from "@gasboost/app";
import { z } from "zod";

const router = new AppsScriptRouter<AppsScriptPostRequest>()
  .route("createExpense", {
    input: z.object({ amount: z.number().int().positive() }),
    handle({ amount }, context, metadata) {
      // metadata は未検証。認証・認可はアプリ側で行う。
      return { amount, accepted: true };
    },
  })
  .route("cancelExpense", {
    input: z.object({ id: z.string() }),
    handle: ({ id }) => ({ cancelledId: id }),
  });

export type ExpenseRouter = typeof router;

new AppsScript().post((request, context) =>
  router.dispatch(request.query("rpc"), request, context),
);
```

呼び出し側は `@gasboost/client` 0.8.0 以降の GAS 専用エントリを使います。ルートをチェーンした結果から型を取得し、受信側のコードは型だけを import します。

```ts
// 呼び出し側（GAS バックエンド）
import { MicroServiceClient } from "@gasboost/client/service";
import type { ExpenseRouter } from "@example/expense";

const expenses = new MicroServiceClient<ExpenseRouter>({
  url: "https://script.google.com/macros/s/DEPLOYMENT_ID/exec",
  queryPath: "rpc",
  metadataProviders: [() => ({ traceId: Utilities.getUuid() })],
});

const expense = expenses.call("createExpense", { amount: 5000 });
const amount: number = expense.amount;
```

- `queryPath` はクエリのキー名（既定値 `path`）です。上の例は `?rpc=createExpense` に `{ input, metadata? }` を JSON で POST します。URL はクエリ・フラグメントなしの HTTPS URL を指定します。`UrlFetchApp.fetch` はリダイレクトを追跡し、同期的に完了します。
- `metadataProviders` は呼び出しごとに順番に評価し、同じキーは後の値で上書きします。認証情報は業務入力や URL に含めず、サーバー側の Provider で取得してください。認証機能は組み込まれていません。
- 業務入力の型は `parse` の戻り値です。入出力には JSON で往復できる値を使い、型が変わる変換や非同期処理は避けてください。入力なしの場合は `null` とそれを受け付けるスキーマを使います。応答の業務データは実行時に再検証しません。
- サービスは `AppsScriptRouter<AppsScriptPostRequest>` に登録します。ルート固有の Middleware は処理を続ける場合に `return next()` を使います。拒否理由を公開する場合は `AppsScriptError` を throw または return します。HTTP 出力や `undefined` などで中断すると、本文は公開せず `SERVICE_REJECTED` を返します。Router の外側で処理を中断する共通・POST Middleware はこの変換の対象外です。
- ハンドラの戻り値に `undefined` や非有限の数値が含まれる場合は `INTERNAL_ERROR` を返します。
- 応答は `{ result }` または `{ error: { code, message } }` です。入力検証失敗は `INVALID_INPUT`、ルート内の予期しない例外は `INTERNAL_ERROR` になります。`AppsScriptError` のコードとメッセージはそのまま公開されます。クライアントはこれらを `AppsScriptRpcError` として投げ、通信失敗・非 2xx は `TRANSPORT_ERROR`、不正な応答は `INVALID_RESPONSE` とします。
- この通信形式は JSON-RPC 2.0 非準拠です。通常の HTTP / MCP ハンドラは従来のリクエストと出力を扱い、サービスの型には含まれません。`AppsScript.call` の登録も自動公開されません。公開範囲は受信側の `dispatch` で決まるため、公開対象を限定する場合は専用の Router を使ってください。

## 型安全な RPC

バックエンドで `@gasboost/app` を使って RPC を定義します。

```ts
// backend/main.ts

import { AppsScript, type InferAppsScript } from "@gasboost/app";

const app = new AppsScript()
  .call("sum", ({ a, b }: { a: number; b: number }) => a + b)
  .call("getUser", async (id: string) => ({
    id,
    name: "Taro",
  }));

export default app;

export type AppType = InferAppsScript<typeof app>;
```

フロントエンドでは `AppType` を型として共有します。

```ts
import { appsScriptClient } from "@gasboost/client";
import type { AppType } from "../backend/main";

const { client } = appsScriptClient<AppType>();
```

これにより、登録された RPC が型安全な関数として利用できます。

```ts
const total = await client.sum({ a: 1, b: 2 });

const user = await client.getUser("user-1");
```

引数型と戻り値型は `AppType` から推論されます。

存在しない RPC や不正な引数は TypeScript 上で検出できます。

## RPC metadata pipeline

業務 input と独立した `RpcMetadata = Record<string, unknown>` を全 RPC へ渡せます。client は metadata の意味を解釈せず、認証対象 RPC の判定もしません。認証の namespace / schema は auth 側の adapter が所有します。

```ts
import { appsScriptClient, type MetadataProvider } from "@gasboost/client";

const tracingMetadataProvider: MetadataProvider = () => ({
  "@my-app/tracing": { traceId: crypto.randomUUID() },
});

const { client } = appsScriptClient<AppType>({
  metadataProviders: [tracingMetadataProvider],
});

// 認証更新 RPC は独立した raw client で実行します。
const rawClient = appsScriptClient<AppType>().client;
const authenticatedClient = appsScriptClient<AppType>({
  metadataProviders: [async () => {
    const token = await getFreshToken(rawClient);
    return token ? { "@my-app/auth": { token } } : undefined;
  }],
}).client;

await client.sum({ a: 1, b: 2 });
await client.sum(
  { a: 1, b: 2 },
  {
    metadata: { "@my-app/tracing": { traceId: "explicit-trace" } },
  },
);

// input が undefined の RPC も従来通り0引数で呼べます。
// metadata を渡す場合は input の位置を空けます。
await client.ping(undefined, {
  metadata: { "@my-app/tracing": { traceId: "ping" } },
});
```

metadata だけを付ける no-input RPC では、`AppsScriptTransport` は GAS の引数制約に合わせて `google.script.run[name](null, metadata)` を送ります（[Google の引数仕様](https://developers.google.com/apps-script/guides/html/reference/run#myfunction...)）。GAS global wrapper・`dispatch`・middleware の `invocation.input`・handler が受け取る値は `null` です。明示的な `null` 入力を維持するため、サーバー側では `undefined` に正規化しません。metadata も input も未指定なら従来通り0引数で送り、サーバーの input は `undefined` です。直接 `dispatch(name, undefined, metadata)` を呼ぶ場合も `undefined` を保持します。

provider は Job の実行時（queue 待機後・retry 時も含む）に登録順で await して評価します。同期・非同期 provider を混在できます。認証更新 RPC が実行中 Job と同じ queue を待つとデッドロックになるため、更新には独立した raw client を使います。各 provider の結果を登録順に shallow merge し、最後に per-call metadata を合成します。同じ namespace の値は丸ごと後の値で置き換えます。深い merge は行いません。provider が返す `undefined` はスキップし、全て未指定なら metadata を省略します。input と元の metadata object は変更しません。provider の例外は Job を失敗させ、Transport は呼び出しません。

`RpcCallOptions` は RPC の第2引数です。metadata は input 型にも result 型にも加わりません。

既存 client に scoped provider を追加するには `withMetadataProviders` を使います。

```ts
import { withMetadataProviders } from "@gasboost/client";
const scopedClient = withMetadataProviders(client, [tracingMetadataProvider]);
```

`appsScriptClient` が生成した client 専用です。同じ RPC 型・Transport・Job Queue を保持し、元の client や別の scoped client の provider を変更しません。合成順は元の provider → scoped provider → per-call metadata です。

旧 `createAuthenticatedClient` と RPC 名リストは廃止しました。業務 handler は token を input として定義せず、必要な middleware が metadata を解釈します。

## RPC Transport

`@gasboost/client` は RPC の実行先を `Transport` として抽象化しています。

デフォルトでは `AppsScriptTransport` が利用され、Google Apps Script が提供する `google.script.run` を通して RPC を実行します。

```ts
const { client } = appsScriptClient<AppType>();
```

例えば、

```ts
await client.sum({ a: 1, b: 2 });
```

はデフォルトでは対応する GAS のサーバー関数を、

```text
google.script.run.sum({ a: 1, b: 2 })
```

のように呼び出します。

成功時には `RpcResponse.contents` を JSON として parse し、その結果を返します。

GAS 側の失敗は Promise の reject としてそのまま伝播します。

### Transport の差し替え

`appsScriptClient()` には任意の `Transport` を指定できます。

```ts
import { appsScriptClient, FetchTransport } from "@gasboost/client";

const { client } = appsScriptClient<AppType>({
  transport: new FetchTransport({
    endpoint: "/rpc",
  }),
});
```

`Transport` は次のインターフェースを持ちます。

```ts
interface Transport {
  call(
    name: string,
    input?: unknown,
    metadata?: RpcMetadata,
  ): Promise<RpcResponse>;
}
```

独自の `Transport` を実装することで、RPC の実行先を差し替えられます。

```ts
import type { RpcMetadata, RpcResponse, Transport } from "@gasboost/client";

class CustomTransport implements Transport {
  public async call(
    name: string,
    input?: unknown,
    metadata?: RpcMetadata,
  ): Promise<RpcResponse> {
    // 任意の RPC transport
  }
}
```

### AppsScriptTransport

`AppsScriptTransport` は `google.script.run` を利用する標準 Transport です。

```ts
import { AppsScriptTransport } from "@gasboost/client";

const transport = new AppsScriptTransport();
```

`appsScriptClient()` に `transport` を指定しなかった場合、自動的に `AppsScriptTransport` が利用されます。

### FetchTransport

`FetchTransport` は HTTP endpoint に対して `fetch` で RPC を実行する Transport です。

```ts
import { FetchTransport } from "@gasboost/client";

const transport = new FetchTransport({
  endpoint: "/rpc",
});
```

RPC 名は endpoint の末尾に追加されます。

```text
POST /rpc/{rpcName}
```

引数は JSON body として送信されます。

```json
{
  "input": { "a": 1, "b": 2 }
}
```

成功した HTTP response の body は `RpcResponse.contents` として扱われます。

HTTP endpoint がエラーを返した場合、次の形式の error response を利用できます。

```json
{
  "error": {
    "name": "Error",
    "message": "RPC failed",
    "stack": "..."
  }
}
```

`FetchTransport` は特定の開発環境やサーバー実装には依存しません。

Vite、Cloud Run、Cloudflare Workers など、同じ RPC protocol を提供する任意の HTTP endpoint に利用できます。

## Export

現在 `@gasboost/client` から公開されている主な API:

```ts
appsScriptClient;
withMetadataProviders;
RpcMetadata;
MetadataProvider;
RpcCallOptions;

AppsScriptTransport;
FetchTransport;

Transport;
RpcResponse;

AppsScriptJob;
AppsScriptJobStore;
AppsScriptHistoryPipeline;
```

## ローカル RPC について

`@gasboost/vite` の `dev` plugin は、Vite Dev Server 上に Local RPC endpoint を提供します。

```text
POST /__gasboost/{rpcName}
```

`FetchTransport` を利用することで、この endpoint に RPC を送信できます。

```ts
const { client } = appsScriptClient<AppType>({
  transport: new FetchTransport({
    endpoint: "/__gasboost",
  }),
});
```

ただし、`@gasboost/client` 自体は Vite やローカル開発環境を判定しません。

開発環境で `FetchTransport` を自動的に利用する仕組みは `@gasboost/vite` が担当します。

## 責務

`@gasboost/client` が担当するもの:

- `AppType` に基づく型安全 RPC client
- RPC Transport の抽象
- `google.script.run` を利用する `AppsScriptTransport`
- HTTP RPC を利用する `FetchTransport`
- JSON response の parse
- RPC / 非同期処理の Job Queue
- Job の状態管理
- pending Job の cancel
- Job の retry
- Job Store の購読
- GAS Container と iframe の History 同期

開発環境に応じた Transport の選択は `@gasboost/vite` が担当します。

React 固有の処理は `@gasboost/react` が担当します。

## JSON Response

RPC のレスポンスは JSON として扱われます。

```ts
const user = await client.getUser("user-1");
```

例えばバックエンドが、

```ts
{
  id: "user-1",
  name: "Taro",
}
```

を返した場合、フロントエンドでも同じ構造の object として取得できます。

不正な JSON が返された場合は `JSON.parse` のエラーになります。

### Date

`Date` は JavaScript の `Date` instance には復元されません。

例えばバックエンドが、

```ts
{
  createdAt: new Date("2026-09-04T00:00:00.000Z"),
}
```

を返した場合、クライアントでは、

```ts
{
  createdAt: "2026-09-04T00:00:00.000Z",
}
```

のように string として取得されます。

`@gasboost/app` の `InferAppsScript` も、この JSON シリアライズ後の型に合わせて `Date` を `string` として推論します。

## appsScriptClient

```ts
const { client, jobs } = appsScriptClient<AppType>();
```

`appsScriptClient()` は次の2つを返します。

```ts
{
  client,
  jobs,
}
```

### `client`

`AppType` から生成される型安全な RPC client です。

### `jobs`

RPC と非同期処理の Job を管理します。

現在以下の API を提供します。

```ts
jobs.start(label, execute);
jobs.cancel(jobId);
jobs.retry(jobId);
jobs.subscribe(listener);
jobs.getSnapshot();
```

## Job

`client` 経由で実行した RPC は自動的に Job として管理されます。

```ts
const { client, jobs } = appsScriptClient<AppType>();

const promise = client.getUser("user-1");

const snapshot = jobs.getSnapshot();
```

デフォルトでは RPC 名が Job の `label` になります。

```ts
job.label === "getUser";
```

第2引数の `label` で表示名を指定できます。

```ts
const promise = client.getUser("user-1", {
  label: "ユーザー情報の取得",
  metadata: { requestId: "example" },
});

jobs.getSnapshot()[0].label === "ユーザー情報の取得";
```

`metadata` は省略可能です。引数なし RPC では `client.someRpc(undefined, { label: "同期処理" })` のように指定します。
ラベルはローカルの Job 表示にのみ使用され、サーバーへの RPC メソッド名・input・metadata には含まれません。`jobs.retry(id)` でも指定したラベルを維持します。

Job には一意な `id` が割り当てられます。

## Job Status

Job は次の状態を持ちます。

```text
pending
running
success
failed
```

状態は `status` から取得できます。

```ts
job.status;
```

個別の判定メソッドも利用できます。

```ts
job.isPending();
job.isRunning();
job.isSuccess();
job.isFailed();
```

Job は次の情報も保持します。

```ts
job.id;
job.label;
job.createdAt;
job.endedAt;
job.result;
job.error;
```

## Job の実行

RPC 以外の任意の非同期処理も、同じ Job Queue で管理できます。

```ts
const { jobs } = appsScriptClient<AppType>();

const result = await jobs.start("load-data", async () => {
  return await loadData();
});
```

`client` から実行された RPC と `jobs.start()` は同じ Queue / Runner を共有します。

## 並列実行

Job Runner は複数 Job の並列実行に対応しています。

現在の最大同時実行数は `30` です。

上限を超えた Job は `pending` として Queue に残り、実行中の Job が完了すると順次実行されます。

## 成功した Job

成功した Job は完了後に Job 一覧から削除されます。

```ts
jobs.getSnapshot();
```

には、実行中・待機中・失敗した Job が主に残ります。

## 失敗した Job

失敗した Job は一覧に `failed` 状態で残ります。

```ts
const failedJob = jobs.getSnapshot().find((job) => job.status === "failed");
```

エラーは `job.error` から取得できます。

## Retry

失敗した Job は ID を指定して再実行できます。

```ts
jobs.retry(job.id);
```

元の Job は一覧から削除され、同じ `label` と `execute` を利用した新しい Job が Queue に追加されます。

そのため、retry 後の Job は新しい ID を持ちます。

## Cancel

`pending` 状態の Job はキャンセルできます。

```ts
jobs.cancel(job.id);
```

キャンセルされた Job は Queue と Job 一覧から削除され、対応する Promise は `AppsScriptJobCancelledError` で reject されます。

すでに `running` になった Job はキャンセルされません。

現在の cancel は、実行開始前の Job を Queue から取り除くための機能です。

## Job の購読

Job 一覧の変更を購読できます。

```ts
const unsubscribe = jobs.subscribe(() => {
  console.log(jobs.getSnapshot());
});
```

購読を解除する場合:

```ts
unsubscribe();
```

`getSnapshot()` は現在の Job 一覧を返します。

```ts
const jobsSnapshot = jobs.getSnapshot();
```

このインターフェースは React の `useSyncExternalStore` から直接利用できる形になっています。

React から利用する場合は `@gasboost/react` の `useAppsScriptJob` を利用できます。

## History

`AppsScriptHistoryPipeline` は Google Apps Script Web アプリケーションの navigation state を同期するための仕組みです。

```ts
import { AppsScriptHistoryPipeline } from "@gasboost/client";
```

Google Apps Script が提供する、

- `google.script.history`
- `google.script.url`

と iframe 側の History を同期します。

```text
GAS Container History
        ↕
AppsScriptHistoryPipeline
        ↕
iframe History
```

通常 React アプリケーションでは、直接利用する代わりに `@gasboost/react` の `AppsScriptRouter` を利用します。

## 関連パッケージ

- `@gasboost/app` — バックエンドと RPC 契約の定義
- `@gasboost/bridge` — external frontend と GAS iframe 間の中継
- `@gasboost/react` — React integration

## License

MIT

### Coded RPC errors (0.6.0+)

組み込みの `AppsScriptTransport` / `FetchTransport` は、RPC失敗時に
公開型 `AppsScriptRpcError` をthrowします。任意のアプリ固有コードを判定できます。

```ts
import { AppsScriptRpcError } from "@gasboost/client";

try {
  await client.createEmployee({ name: "Taro" });
} catch (error) {
  if (
    error instanceof AppsScriptRpcError &&
    error.code === "EMPLOYEE_ALREADY_EXISTS"
  ) {
    // アプリ側で表示・復旧処理を選びます。
  }
}
```

App 5.5.0以降で明示したエラーは `code` と公開用 `message` を復元します。
GASはmessage内のバージョン付きwire形式、Fetchは同形式を運ぶ従来のViteレスポンスと
`{ error: { code: string, message: string } }` を受け付けます。
サーバースタックは復元しません。未知・不正な形式、コードなしの旧サーバーエラー、
ネットワーク失敗は `INTERNAL_ERROR` / `An unexpected error occurred` になります。
従来のname/message/stackのそのままの復元からの動作変更です。
AppとClientを一緒に更新してください。成功結果・型推論・カスタムTransportの契約は従来通りです。
