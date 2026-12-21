# Changelog

## 0.9.0

- RPC metadata provider が Promise を返せるようになりました。登録順に解決し、Job の再試行時にも再評価します。
- 同期 provider の transport 呼び出しタイミングと、同期専用 `MicroServiceClient` の契約を維持します。

## 0.8.0

- GAS バックエンドから型付きの同期 POST を実行する `MicroServiceClient` を `@gasboost/client/service` に追加しました。

## 0.7.0

- `RpcCallOptions.label` で RPC Job の表示名を指定できるようになりました。省略時は従来どおり RPC メソッド名を使用します。
- ラベルはローカルの Job 表示にのみ使用し、Transport や RPC metadata には送信しません。再試行時も指定したラベルを維持します。

## 0.6.0

- `AppsScriptRpcError` を公開し、GAS / Fetch両transportで任意のRPCエラーコードを復元します。
- コードなし・不正な失敗は安全な `INTERNAL_ERROR` に正規化。従来のサーバーメッセージ・スタックの復元は廃止します。
