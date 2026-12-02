# stocks-race-24h-b167

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b167/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b167/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Deterministic rotation bot for the 24h tokenized-stocks race (NVDAX, QQQX,
SPYX, TSLAX). A SPYX base leg is held for most of the window; a second leg
rotates every 180 bars into the symbol with the strongest 164-bar momentum
when it beats the incumbent by more than 29 bps, and parks in cash when all
momentum is non-positive. The rotation leg takes profit at +150 bps, stops
at -180 bps and exits by bar 980; the base exits at bar 1362. A small SPYX
pacer flips every 45 bars from bar 120 until 26 trades have filled, keeping
a cash reserve. Buys are capped by weight room and a cash keep; sells use
the full tracked lot quantity.
