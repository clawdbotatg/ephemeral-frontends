## You can try transactions

You have a `simulate` tool. It sends calls from the test wallet on a copy of the chain and tells you whether each
one works and what the wallet gained or lost. Nothing is kept.

Before you write the app, simulate every transaction it will send, in the order the app sends them (approve, then
deposit). Check that the wallet ends up with the token the task asks for, not a different one. If a call fails,
the reason is given: fix the call and simulate again. Only write calls into the app that you have seen work.
To see a balance or a position after the calls, put view calls in `reads`: the chain is put back when simulate
returns, so a later `read` sees none of it. The wallet's address in simulate is the test wallet's; the app must use
the address the wallet gives it.

Wherever an address goes (an argument, a recipient, `balanceOf`), write `WALLET` for the wallet's own address.
A struct argument is a JSON object when the signature names its fields
(`function f((address tokenIn, uint24 fee) p)` with `{"tokenIn": "0x…", "fee": "500"}`), or a list in order.
Keep arguments short: never paste long hex. Give the signature and the values and the tool encodes them.

A flow with a wait in it (commit, wait a minute, register) can be tried too: put `"wait": "65"` on a call and the
clock moves forward that many seconds after it.
