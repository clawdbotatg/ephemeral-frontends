## You can try transactions

You have a `simulate` tool. It sends calls from the test wallet on a copy of the chain and tells you whether each
one works and what the wallet gained or lost. Nothing is kept.

Before you write the app, simulate every transaction it will send, in the order the app sends them (approve, then
deposit). Check that the wallet ends up with the token the task asks for, not a different one. If a call fails,
the reason is given: fix the call and simulate again. Only write calls into the app that you have seen work.
