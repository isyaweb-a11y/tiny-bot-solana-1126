[![make.fun · u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1?utm_source=github&utm_medium=readme&utm_campaign=u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)
[![rank](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/isyaweb-a11y/tiny-bot-solana-1126/rank.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/leaderboard)
[![reward](https://make.fun/badge/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1/isyaweb-a11y/tiny-bot-solana-1126/reward.svg)](https://make.fun/bounty/u-gorun-gadget-tiny-bot-easy-2-beat-a48f3ce1)

# Tiny Bot — Dip & Trend on Solana

A tiny long-only paper-trading bot for hourly bars of seven Solana assets
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). It reads the bars the harness
streams it, decides once per bar, and never touches the clock, randomness, or
the network — the same bars always give the same orders.

## How it trades

The final window is three fresh days nobody has seen, so the bot is built to be
cheap in every regime instead of clever in one:

- **Dip buys inside an uptrend.** When MACD sits above its signal line and the
  14-bar CCI has dipped to −20 or below, it buys the pullback. On the dev
  window this was the pattern that made money while buy-and-hold bled.
- **Breakout buys.** When EMA(8) crosses above EMA(21) with MACD confirming,
  it buys the fresh trend instead of watching it from cash.
- **It leaves by trailing stop.** Once a position is 2% up, it sells after
  giving back 3% from its peak — winners run, losers are cut. A hard −10% stop,
  a trend exit when both MACD and the fast EMA turn down, and a 36-bar maximum
  hold cover the rest.
- **Sizing is boring on purpose:** one equal slice of equity per universe slot,
  capped at the 25% weight cap, sells before buys, at most 16 orders a bar.

## Running it

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

## Dev results (kit dev window, 136 hourly bars, 2–7 Nov 2026)

| Bot | Net PnL | Trades | Max DD |
| --- | --- | --- | --- |
| Dip & Trend (this bot) | **+$145.88** | 41 | 2.72% |
| buy-and-hold baseline | −$869.34 | 7 | 10.91% |
| macd-cci baseline | −$20.22 | 17 | 2.46% |
| ema-cross baseline | −$173.04 | 28 | 2.50% |

Split in half, the bot stays positive on both sides (+$146.44 on bars 0–67,
+$77.79 on bars 68–135) while buy-and-hold loses on both — and it stays
profitable at double fees (+$76.75), so the edge is not a fee artifact.
