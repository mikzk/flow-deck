# flow-deck

会話の流れと、**ほかのターミナルがいま何をしているか**を 1 枚で見る。Claude Code と Codex の両方で使える。
「計画」のターミナルの横に置いておくためのもの。

<img src="./media/flow-deck.png" width="420" alt="flow-deck の画面(作り物のデータ)">

[rintaroyamaoka/claude-context-flow](https://github.com/rintaroyamaoka/claude-context-flow)(MIT)を元にした改変版。

## 見えるもの

- **ターミナル** — 開いている Claude Code と Codex を並べる。名前、頼まれた仕事のうち終わった分の線(`3/5`)、いまの仕事、待ちの数、経過時間
- **流れ** — ターンの並び。本筋と寄り道に分ける
- **いま** — 走っている依頼と、直近のツール。動いている間だけ細い波が流れる
- **いちばん上の 1 行** — モデル、コンテキスト量(70% を超えると黄、90% から赤)、Codex の使用制限
- **あなたの番** — 人の判断・確認・許可を待っているもの。無ければ欄ごと消える
- **次の仕事** — 頼んだがまだ始めていないもの

## 使い方

Node.js 23.6 以上が要る。依存パッケージと build は無い。

### Claude Code のペインとして

```
claude plugin install flow-deck --marketplace mikzk/flow-deck
```

ペインは自動で開く。元の context-flow と両方を入れると、要約の呼び出しも 2 重になる。どちらかを切る。

```
claude plugin disable context-flow@claude-context-flow
```

`/flow-deck` で開き直す。`/flow-deck color` で差し色(aurora / ocean / sakura / mono)、`/flow-deck bg` で背景を切り替える。

### Codex と使う(単体の画面)

Codex には横にペインを足す仕組みが無いので、端末を分割して隣で動かす。

```
git clone https://github.com/mikzk/flow-deck
cd flow-deck
npm link

flow-deck codex     # 右に画面を出してから Codex を開く
flow-deck side      # もう開いている端末の右に出す
flow-deck           # この端末にそのまま出す
```

Codex の入力欄に `!flow-deck` と打っても右に開く(herdr だけ。会話の名前から自分のペインを探すので、同じ名前の会話が 2 つ開いていると開けない)。

自動の分割は herdr・tmux・Windows Terminal に対応。`1`〜`9` かクリックで見る会話を切り替え、`↑↓` で流れをさかのぼり、`q` で終わる。

| 引数 | |
| --- | --- |
| `--focus <名前>` | はじめに開くターミナル。既定は「計画」か plan |
| `--no-ai` | 要約を頼まない。線・仕事の名前・あなたの番などは出なくなる |
| `--color <名前>` | 差し色 |

## 知っておくこと

- **読むだけ。** `~/.claude` と `~/.codex` の記録を読み、どちらにも書かない。鍵や認証のファイルは開かない。
- **閉じた Codex の会話は、開いている画面の数と照らして外す。** 裏方のプロセスが会話を開いたままにするため。数を調べた結果だけ、一時フォルダに控える。
- **ペインの要約は Haiku を呼ぶ**(元の context-flow と同じ)。
- **線と仕事の数は、AI が依頼と返事を読んで数えたもの。** どちらの記録にもやることの一覧が無いため。直近の最大 8 件が対象で、数え違いはありうる。「あなたの番」も同じで、見落としや拾いすぎがありうる。
- **要約は利用枠を使う。** ターンの始まりと終わりに、ターミナルごとに 1 回。開いている会話の流れは、終わったターンごとに 1〜2 回。Claude の会話は Haiku、Codex の会話は軽いモデル(gpt-6-luna)に頼み、別の会社へは渡さない。
- **要約の控えは `~/.flow-deck` に置く。** 何枚開いても同じ会話を 2 度は頼まない。14 日使わない控えは消す。
- **Codex の「許可待ち」は見分けられない。** 記録に残らないので「動作中」と出る。
- **単体の画面では、Claude Code のコンテキストは量だけ。** 記録にウィンドウの大きさが無いので % は出ない。
- 記録の形はどちらも公開された仕様ではない。更新で読めなくなることがある。

## 元から変えたこと

- ターミナルの一覧と、Codex・単体の画面を足した
- 全体に流れる虹と棒の波形をやめ、動くのは「いま」の波・印・見出しの光だけにした
- 描き直しを毎秒 30 回から、動いている間 12 回・止まっている間 1 回に減らした
- 起動アニメーション(花火・雷・台風)、警報の火花、一部の配色を外した

## 開発

```
npm test                 # 記録の読み取り・集め方・単体の画面
npm run test:pane        # ペイン(claude plugin test)
npm run validate
```

`plugin/hooks/domain/` が両方で使う純粋な組み立て、`plugin/hooks/{app,ui}` がペイン、`plugin/cli/` が単体の画面。

## ライセンス

MIT。元の著作権表示は [LICENSE](./LICENSE) に残している。
